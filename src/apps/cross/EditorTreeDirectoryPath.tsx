import { useLayoutEffect, useRef, useState } from "react";
import { homeForDirectoryInput, resolveBrowserDirectoryInput } from "../../lib/local-files/browser-preferences";
import type { FileRoot } from "../../lib/local-files/file-model";
import { localFileService } from "../../lib/local-files/service";
import type { TreeLocation } from "./EditorDirectoryTree";

export function EditorTreeDirectoryPath({ directory, name, path, roots, navigate, homeDirectory }: {
  homeDirectory?(): Promise<string>;
  directory: TreeLocation;
  name: string;
  path?: string;
  roots: readonly FileRoot[];
  navigate(target: TreeLocation, signal: AbortSignal): Promise<void>;
}) {
  const [value, setValue] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const editing = value !== undefined;
  useLayoutEffect(() => {
    if (editing) { input.current?.focus(); input.current?.select(); }
  }, [editing]);
  useLayoutEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  const finish = () => { setValue(undefined); setBusy(false); setError(""); };
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    finish();
    requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  };
  const submit = async () => {
    if (value === undefined || request.current) return;
    const operation = new AbortController();
    request.current = operation;
    setBusy(true);
    setError("");
    try {
      const home = await homeForDirectoryInput(value, directory.rootId, roots, homeDirectory);
      operation.signal.throwIfAborted();
      const paths = home !== undefined || /^(?:\/|\\|[a-z]:[\\/])/i.test(value.trim())
        ? await Promise.allSettled(roots.map(async root => ({ id: root.id, path: await localFileService.displayPath(root.id, "") })))
        : [];
      operation.signal.throwIfAborted();
      const target = resolveBrowserDirectoryInput(value, directory.rootId, paths.flatMap(result => result.status === "fulfilled" ? [result.value] : []), home);
      await navigate(target, operation.signal);
      operation.signal.throwIfAborted();
      finish();
      requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
    } catch (cause) {
      if (!operation.signal.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (request.current === operation) { request.current = null; setBusy(false); }
    }
  };
  return <div className="workbench-tree-directory-path">
    {editing ? <input ref={input} type="text" aria-label="文件树目录路径" aria-busy={busy} aria-invalid={Boolean(error)}
      value={value} readOnly={busy} spellCheck={false} placeholder="授权根内相对路径或完整路径"
      onChange={event => { setValue(event.target.value); setError(""); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") cancel();
        else void submit();
      }} />
      : <button ref={button} type="button" title={path} aria-label={`目录路径：${name}，点击编辑`}
        onClick={() => setValue(path ?? directory.node)}>{name}</button>}
    {error && <p className="workbench-tree-note" role="alert">{error}</p>}
  </div>;
}
