import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { useNativeMenuActions } from "../../hooks/useNativeMenuActions";
import { captureAppearance } from "./capture/appearance";
import { ScreenAccess, screenAccessRequired } from "./capture/ScreenAccess";
import { useWindowSelection } from "./capture/WindowSelection";
import { CaptureRegion } from "./CaptureRegion";
import { capturePng, readClipboardPng, type CaptureMode } from "./screenshot";

const methods = [
  ["region", "区域截屏"], ["window", "窗口截屏"], ["full", "全屏截屏"], ["flameshot", "Flameshot 标注"],
] as const;

type Receiver = (png: Blob) => Promise<void>;
export function ScreenshotButton({ destination, disabled, prepare, allowWithoutDestination = false }: {
  allowWithoutDestination?: boolean;
  destination: string;
  disabled?: string;
  prepare: () => Receiver;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [capture, setCapture] = useState(false);
  const [delay, setDelay] = useState(0);
  const [hide, setHide] = useState(false);
  const [crop, setCrop] = useState<{ image: Blob; receive: Receiver }>();
  const [error, setError] = useState("");
  const live = useRef(false);
  const running = useRef(false);
  const windows = /^Win/.test(navigator.platform);
  const timedWindow = windows || /Linux/.test(navigator.platform);
  const windowSelection = useWindowSelection(/^Mac/.test(navigator.platform));
  const openDialog = () => { setError(""); setOpen(true); };
  const studio = async () => {
    if (running.current || open) return;
    running.current = true;
    setBusy(true);
    try {
      const accept = disabled ? undefined : prepare();
      const result = await invoke<ArrayBuffer>("workbench_open_capture", { destination: disabled ? null : destination, appearance: captureAppearance() });
      if (live.current && result?.byteLength && accept) await accept(new Blob([result], { type: "image/png" }));
    } catch (cause) {
      if (live.current) { setError(String(cause)); setOpen(true); }
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
    }
  };
  useNativeMenuActions({ "browser.screenshot": { run: studio, enabled: !open && !busy } }, allowWithoutDestination || !disabled);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = async (get: () => Promise<Blob>, mode?: CaptureMode, receive?: Receiver) => {
    if (running.current || disabled) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const accept = receive ?? prepare();
      if (mode) setCapture(true);
      let needsCrop = timedWindow && mode === "region";
      const image = await get().catch(cause => {
        if (!live.current || mode !== "region" || cause !== "CROSS_SCREEN_PICKER_NEEDS_CROP") throw cause;
        needsCrop = true;
        return capturePng("full", delay, hide);
      });
      if (!live.current) return;
      if (needsCrop) {
        setCrop({ image, receive: accept });
        return;
      }
      await accept(image);
      setOpen(false);
    } catch (cause) {
      if (cause === "CROSS_SCREEN_PICKER_CANCELLED") return;
      setError(!mode && cause instanceof DOMException ? "无法直接读取剪贴板。请在此窗口按 ⌘V 或 Ctrl+V 粘贴截图。" : String(cause));
    } finally {
      running.current = false;
      setCapture(false);
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!open || crop || disabled) return;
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
    <button type="button" className="btn-icon" aria-label="截屏" title={disabled ?? "截屏 · Shift 点击打开快速截屏与粘贴"} disabled={busy}
      onClick={event => { if (event.shiftKey) openDialog(); else void studio(); }}><ToolbarIcon name="camera" /></button>
    {open && disabled ? <WorkspaceDialog title="截屏" onClose={() => setOpen(false)}>
      <p role="status">{error || disabled}</p>
    </WorkspaceDialog> : crop ? <CaptureRegion image={crop.image} finish={png => {
      setCrop(undefined);
      if (png) void run(async () => png, undefined, crop.receive);
    }} /> : open && <WorkspaceDialog title="截屏" className={`cross-capture-dialog${capture ? " is-capturing" : ""}`} onClose={() => { if (!busy) setOpen(false); }}>
      <p>{destination}</p>
      <div className="cross-capture-actions">
        {methods.map(([mode, label]) => <button key={mode} type="button" disabled={busy || !!disabled}
          title={mode === "window" ? windowSelection.hint : undefined}
          onClick={() => void run(() => capturePng(mode === "window" ? windowSelection.mode : mode, timedWindow && mode === "window" ? Math.max(delay, 3) : delay, hide), mode)}>{label}</button>)}
      </div>
      <div className="cross-capture-options">
        <label>延时 <select className="settings-input" aria-label="截屏延时" value={delay} disabled={busy} onChange={event => setDelay(Number(event.target.value))}>
          {[0, 3, 5, 10].map(seconds => <option key={seconds} value={seconds}>{seconds ? seconds + " 秒" : "立即"}</option>)}
        </select></label>
        <label><input type="checkbox" checked={hide} disabled={busy} onChange={event => setHide(event.target.checked)} />截屏时隐藏当前窗口</label>
        {windowSelection.option}
      </div>
      <button type="button" disabled={busy || !!disabled} onClick={() => void run(readClipboardPng)}>从剪贴板读取图片</button>
      {error === screenAccessRequired ? <ScreenAccess /> : <p role="status">{disabled || error || (busy ? "正在处理图片…" : timedWindow
        ? "窗口截屏至少延时 3 秒，请切到目标窗口并将鼠标移到窗口内。也可按 Ctrl+V 粘贴截图。"
        : "macOS 14 及以上未授权时，可在系统中选择屏幕或窗口。也可按 ⌘V 粘贴 PNG。")}</p>}
    </WorkspaceDialog>}
  </>;
}
