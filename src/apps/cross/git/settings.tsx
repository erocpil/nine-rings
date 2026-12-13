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
  return <Field label="Git Review" desc="Show Git branches and changes in authorized directories, and review diffs and history in Editor. Requires Git.">
    <input type="checkbox" aria-label="Enable Git Review" checked={enabled} onChange={event => {
      try {
        settings.setItem(WORKBENCH_GIT_SETTING, String(event.target.checked));
        window.dispatchEvent(new Event(settingsEvent));
        onError("");
      } catch { onError("Could not save the Git Review setting."); }
    }} />
  </Field>;
}
