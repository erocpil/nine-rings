import { useSyncExternalStore } from "react";
import { Field } from "../../../components/SettingsFields";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { isTauriRuntime } from "../../../lib/runtime";

export const WORKBENCH_GIT_SETTING = "git-review-enabled";
const settingsEvent = "workbench:git-review-settings";

function subscribe(notify: () => void) {
  window.addEventListener(settingsEvent, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(settingsEvent, notify);
    window.removeEventListener("storage", notify);
  };
}

export function useGitReviewEnabled(settings: BrowserSettingsStore) {
  return useSyncExternalStore(subscribe, () => {
    try { return isTauriRuntime() && settings.getItem(WORKBENCH_GIT_SETTING) === "true"; }
    catch { return false; }
  });
}

export function GitSettingsField({ settings, onError }: { settings: BrowserSettingsStore; onError: (error: string) => void }) {
  const enabled = useGitReviewEnabled(settings);
  if (!isTauriRuntime()) return null;
  return <Field label="Git 可视化" desc="在授权目录中显示 Git 分支与变更，从 Editor 查看只读差异和历史。需要本机 Git。">
    <input type="checkbox" aria-label="启用 Git 可视化" checked={enabled} onChange={event => {
      try {
        settings.setItem(WORKBENCH_GIT_SETTING, String(event.target.checked));
        window.dispatchEvent(new Event(settingsEvent));
        onError("");
      } catch { onError("无法保存 Git 可视化设置。"); }
    }} />
  </Field>;
}
