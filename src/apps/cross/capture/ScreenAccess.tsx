import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

export const screenAccessRequired = "CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED";

export function ScreenAccess() {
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
      <strong>Cross 需要屏幕录制权限</strong>
      <p>在「系统设置 → 隐私与安全性」的录屏设置中允许 Cross，然后用 ⌘Q 退出并重新打开 Cross。</p>
      <p>更新后仍无法截屏？请移除列表中的旧条目，再添加「应用程序」中的 Cross。</p>
      <button type="button" onClick={open} disabled={opening}>打开系统设置</button>
      {failed && <span>请手动打开系统设置并搜索「屏幕录制」。</span>}
    </section>
  );
}
