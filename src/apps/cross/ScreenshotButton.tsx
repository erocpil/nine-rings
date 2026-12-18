import { useEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { readClipboardPng } from "./screenshot";

export function ScreenshotButton({ destination, disabled, accept }: {
  destination: string;
  disabled?: string;
  accept: (png: Blob) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(false);
  const running = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = async (get: () => Promise<Blob>) => {
    if (running.current || disabled) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const image = await get();
      if (!live.current) return;
      await accept(image);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof DOMException ? "无法直接读取剪贴板。请在此窗口按 ⌘V 或 Ctrl+V 粘贴截图。" : String(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!open) return;
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const png = Array.from(event.clipboardData?.files ?? []).find(file => file.type === "image/png");
      if (png) void run(async () => png);
      else setError("剪贴板中没有 PNG 图片。");
    };
    window.addEventListener("paste", paste, true);
    return () => window.removeEventListener("paste", paste, true);
  });
  return <>
    <button type="button" className="btn-icon" aria-label="截屏" title={disabled ?? "截屏与剪贴板图片"} disabled={Boolean(disabled)}
      onClick={() => { setError(""); setOpen(true); }}><ToolbarIcon name="camera" /></button>
    {open && <WorkspaceDialog title="截屏" className="cross-capture-dialog" onClose={() => { if (!busy) setOpen(false); }}>
      <p>{destination}</p>
      <div className="cross-capture-actions">
        <button type="button" disabled={busy || !!disabled} onClick={() => void run(readClipboardPng)}>从剪贴板读取图片</button>
      </div>
      <p role="status">{disabled || error || (busy ? "正在处理图片…" : "也可在此按 ⌘V 或 Ctrl+V 粘贴 PNG 截图。")}</p>
    </WorkspaceDialog>}
  </>;
}
