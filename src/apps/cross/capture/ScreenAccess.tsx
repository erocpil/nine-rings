import { invoke } from "@tauri-apps/api/core";
import { createContext, useContext, useState } from "react";

export const CaptureAppName = createContext("Cross");
export const screenAccessRequired = "CROSS_SCREEN_CAPTURE_ACCESS_REQUIRED";

export function ScreenAccess({ measure = false }: { measure?: boolean }) {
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
    <section
      className={
        measure
          ? "cross-screen-access capture-options-measure"
          : "cross-screen-access"
      }
      role="alert"
    >
      <strong>{app} 未能取得截图 · 屏幕录制权限</strong>
      <p>在「隐私与安全性 → 屏幕录制」中允许 Cross，退出并重开应用。</p>
      <p>更新后仍失败，请移除列表中的旧条目，再添加「应用程序」中的 Cross。</p>
      <p>也可按 ⌃⇧⌘4 截取区域，返回后按 ⌘V 粘贴。</p>
      <button type="button" onClick={open} disabled={opening}>
        打开系统设置
      </button>
      {failed && <span>请手动打开系统设置并搜索「屏幕录制」。</span>}
    </section>
  );
}
