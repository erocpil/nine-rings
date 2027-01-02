import type { BrowserSettingsStore } from "./browser-workspace-contract";

export const PREVIEW_INFO_PIN_KEY = "nr:file-browser-preview-info-pinned";
export const PREVIEW_INFO_PIN_EVENT = "nr:file-browser-preview-info-pin-change";
/** Keeps the choice for this session when storage is unavailable. */
let session: boolean | undefined;

export function readPreviewInfoPinned(settings: BrowserSettingsStore): boolean {
  if (session !== undefined) return session;
  try { return settings.getItem(PREVIEW_INFO_PIN_KEY) === "true"; }
  catch { return false; }
}

export function savePreviewInfoPinned(settings: BrowserSettingsStore, pinned: boolean) {
  try { settings.setItem(PREVIEW_INFO_PIN_KEY, String(pinned)); session = undefined; }
  catch { session = pinned; }
  // Quick and full previews can stay mounted together.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PREVIEW_INFO_PIN_EVENT));
}

export function formatFileInfoText(rows: readonly (readonly [string, string])[]): string {
  return rows.map(([label, value]) => `${label}：${value}`).join("\n");
}
