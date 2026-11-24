import { useEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { useTransientMessage } from "../../hooks/useTransientMessage";
import { copyToClipboard } from "../../lib/clipboard";
import { getToolResult, stopTool, type ToolResult, type ToolRun } from "./custom-tools";

export function useDirectoryShell(displayPath: (rootId: string, node: string) => Promise<string>, beforeRun: () => void) {
  const [directory, setDirectory] = useState<{ rootId: string; node: string; path?: string }>();
  const [script, setScript] = useState("");
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<ToolRun>();
  const [result, setResult] = useState<ToolResult>();
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const starting = useRef(false);
  const [busy, setBusy] = useState(false);
  const { message, showMessage, clearMessage } = useTransientMessage();
  const running = Boolean(run && !result?.done);

  const show = (rootId: string, node: string) => {
    setOpen(true);
    if (directory) return;
    setDirectory({ rootId, node });
    void displayPath(rootId, node).then(path => setDirectory(current =>
      current?.rootId === rootId && current.node === node ? { ...current, path } : current,
    )).catch(cause => setError(String(cause)));
  };
  const clear = () => {
    setOpen(false); setDirectory(undefined); setRun(undefined); setResult(undefined);
    setScript(""); setError(""); setPollError(""); setConfirmStop(false);
    clearMessage();
  };
  useEffect(() => {
    if (!run || result?.done) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await getToolResult(run.id);
        if (!live) return;
        setResult(status);
        setPollError("");
        if (status.done) return;
      } catch (cause) {
        if (!live) return;
        setPollError(`读取进度失败，将重试：${String(cause)}`);
      }
      timer = setTimeout(() => void poll(), 250);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [result?.done, run]);

  const submit = async () => {
    if (!directory?.path || !script.trim() || starting.current || running || stopping) return;
    starting.current = true;
    setBusy(true); setError("");
    try {
      beforeRun();
      const { invoke } = await import("@tauri-apps/api/core");
      const started = await invoke<ToolRun>("workbench_run_shell", { rootId: directory.rootId, node: directory.node, script });
      setResult(undefined);
      setPollError("");
      setConfirmStop(false);
      clearMessage();
      setRun(started);
    } catch (cause) { setError(String(cause)); }
    finally { starting.current = false; setBusy(false); }
  };
  const close = () => {
    if (starting.current || stopping) return;
    if (running) setConfirmStop(true);
    else clear();
  };
  const stop = async () => {
    if (!run || stopping) return;
    setStopping(true);
    try { await stopTool(run.id); clear(); }
    catch (cause) { setError(String(cause)); }
    finally { setStopping(false); }
  };
  const outputs = [
    { label: "标准输出", text: result?.stdout },
    { label: "标准错误", text: result?.stderr },
  ];
  const copyOutput = async (label: string, text: string) => {
    try {
      await copyToClipboard(text, { reportFailure: true });
      showMessage(`已复制${label}`);
    } catch {
      showMessage(`复制${label}失败`, "error");
    }
  };

  return {
    show,
    status: directory && !open && <button type="button" className="workbench-shell-status" data-complete={result?.done || undefined} onClick={() => setOpen(true)}>
      {result?.done ? "! 命令已结束" : running ? "! 命令运行中" : "! 目录命令"}
    </button>,
    dialog: directory && open && <WorkspaceDialog title="! 目录命令" onClose={close} dismissOnBackdrop={false}
      initialFocusRef={run ? undefined : input} headingActions={<button type="button" className="btn-icon workbench-shell-minimize"
        aria-label="最小化到状态栏" title="最小化到状态栏" disabled={busy || stopping}
        onClick={() => { setConfirmStop(false); setOpen(false); }}><ToolbarIcon name="minus" /></button>}>
      <section className="workbench-tool-execution workbench-directory-shell">
        <p><strong>工作目录</strong> <code>{directory.path ?? directory.node}</code></p>
        {(error || pollError) && <p role="alert">{error || pollError}</p>}
        {!run ? <form onSubmit={event => { event.preventDefault(); void submit(); }}>
          <label>Shell 命令<input ref={input} aria-label="Shell 命令" spellCheck={false} autoComplete="off" maxLength={32768} value={script} onChange={event => setScript(event.target.value)} /></label>
          <button type="submit" disabled={!directory.path || !script.trim() || busy}>执行</button>
        </form> : <>
          <pre aria-label="已执行命令">$ {script}</pre>
          <p role="status">{result?.done ? result.code === null ? "进程已结束" : `退出状态 ${result.code}` : "正在执行…"}{result?.truncated ? " · 每个输出通道保留最后 128 KiB" : ""}</p>
          {result?.error && <p role="alert">{result.error}</p>}
          {outputs.map(({ label, text }) => <div key={label}>
            <div className="workbench-shell-output-heading">
              <h3>{label}</h3>
              <button type="button" className="btn-icon" aria-label={`复制${label}`} title={`复制${label}`}
                disabled={!text} onClick={() => { if (text) void copyOutput(label, text); }}><ToolbarIcon name="copy" /></button>
            </div>
            <pre tabIndex={0} aria-label={label}>{text ?? ""}</pre>
          </div>)}
          {message && <p role="status">{message}</p>}
        </>}
        {confirmStop ? <footer><span>关闭将强制结束正在执行的命令。继续吗？</span>
          <button type="button" disabled={stopping} onClick={() => setConfirmStop(false)}>继续运行</button>
          <button type="button" disabled={stopping} onClick={() => void stop()}>终止并关闭</button>
        </footer> : run && <footer>
          <button type="button" disabled={busy || running} onClick={() => void submit()}>重新执行命令</button>
        </footer>}
      </section>
    </WorkspaceDialog>,
  };
}
