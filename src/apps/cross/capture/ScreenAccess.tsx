import { invoke } from "@tauri-apps/api/core";
import { createContext, useContext, useState } from "react";

export const CaptureAppName = createContext("Cross");
export const screenAccessRequired = "CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED";

export function ScreenAccess() {
  const app = useContext(CaptureAppName);
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const open = async () => {
    setOpening(true);
    setFailed(false);
    try {
      await invoke("workbench_capture_settings");
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  };
  return (
    <section className="cross-screen-access" role="alert">
      <strong>{app} 未能取得截图 · 屏幕录制权限</strong>
      <p>
        可重试系统选择，或在「隐私与安全性」的录屏设置中允许 {app}
        ，退出并重新打开。
      </p>
      <p>更新后仍无法截屏？请移除列表中的旧条目，再添加 {app}。</p>
      <button type="button" onClick={open} disabled={opening}>
        打开系统设置
      </button>
      {failed && <span>请手动打开系统设置并搜索「屏幕录制」。</span>}
    </section>
  );
}
