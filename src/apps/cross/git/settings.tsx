import { useSyncExternalStore } from "react";
import { Field } from "../../../components/SettingsFields";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { isTauriRuntime } from "../../../lib/runtime";

export const WORKBENCH_GIT_SETTING = "git-review-enabled";
const wrapLinesSetting = "git-review-wrap-lines";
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

export function useGitReviewWrapping(settings: BrowserSettingsStore) {
  const wrap = useSyncExternalStore(subscribe, () => {
    try { return settings.getItem(wrapLinesSetting) === "true"; }
    catch { return false; }
  });
  const setWrap = (value: boolean) => {
    settings.setItem(wrapLinesSetting, String(value));
    window.dispatchEvent(new Event(settingsEvent));
  };
  return { wrap, setWrap };
}

export function GitSettingsField({ settings, onError }: { settings: BrowserSettingsStore; onError: (error: string) => void }) {
  const enabled = useGitReviewEnabled(settings);
  if (!isTauriRuntime()) return null;
  return <Field label="Git Review" desc="显示已授权目录中的 Git 分支和改动，并在 Editor 中审阅差异与历史。需要本机安装 Git。">
    <input type="checkbox" aria-label="启用 Git Review" checked={enabled} onChange={event => {
      try {
        settings.setItem(WORKBENCH_GIT_SETTING, String(event.target.checked));
        window.dispatchEvent(new Event(settingsEvent));
        onError("");
      } catch { onError("无法保存 Git Review 设置，请检查本地存储后重试。"); }
    }} />
  </Field>;
}
