import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Field } from "../../components/SettingsFields";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { applyInterfaceAppearance, INTERFACE_STYLES, normalizeInterfaceStyle } from "../../lib/interface-style";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";

const appearanceEvent = "file-workbench:palette";
const colorOptions = [{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }] as const;
const widthOptions = [{ value: "wide", label: "宽幅" }, { value: "standard", label: "标准" }, { value: "narrow", label: "窄幅" }] as const;
const keys = { style: "interface-style", color: "interface-color-mode", width: "text-width" } as const;

function subscribeAppearance(notify: () => void) {
  window.addEventListener(appearanceEvent, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(appearanceEvent, notify);
    window.removeEventListener("storage", notify);
  };
}

function readSetting(settings: BrowserSettingsStore, key: string) {
  try { return settings.getItem(key); } catch { return null; }
}

function useWorkbenchAppearanceSetting(settings: BrowserSettingsStore) {
  const style = useSyncExternalStore(subscribeAppearance, () => {
    const value = normalizeInterfaceStyle(readSetting(settings, keys.style) ?? readSetting(settings, "palette"));
    return value === "calm-compact" ? "calm" : value;
  });
  const color = useSyncExternalStore<"light" | "dark">(subscribeAppearance, () => {
    const value = readSetting(settings, keys.color);
    if (value === "light" || value === "dark") return value;
    const legacy = readSetting(settings, "palette");
    if (legacy === "dark") return "dark";
    if (legacy === "light" || legacy === "calm" || legacy === "mono-aware") return "light";
    return readSetting(settings, "dark") === "true" ? "dark" : "light";
  });
  const width = useSyncExternalStore(subscribeAppearance, () => {
    const value = readSetting(settings, keys.width);
    return value === "standard" || value === "narrow" ? value : "wide";
  });
  return { style, color, width };
}

export function useWorkbenchAppearance(settings: BrowserSettingsStore) {
  const { style, color, width } = useWorkbenchAppearanceSetting(settings);
  useLayoutEffect(() => {
    document.documentElement.dataset.workbenchPalette = style === "classic" ? color : style;
    applyInterfaceAppearance({ interface_style: style, interface_color_mode: color, theme: color });
  }, [style, color]);
  useLayoutEffect(() => {
    document.documentElement.dataset.textWidth = width;
  }, [width]);
}

export function WorkbenchAppearanceFields({ settings, onError }: {
  settings: BrowserSettingsStore;
  onError: (message: string) => void;
}) {
  const { style, color, width } = useWorkbenchAppearanceSetting(settings);
  const fields = [
    { key: keys.style, label: "界面风格", description: "应用于 File Workbench 的浏览、编辑和手册窗口。", value: style, options: INTERFACE_STYLES },
    { key: keys.color, label: "配色", description: "为当前风格选择浅色或深色。", value: color, options: colorOptions },
    { key: keys.width, label: "文本宽度", description: "调整桌面编辑器与 Markdown 预览的正文宽度。", value: width, options: widthOptions },
  ];
  return <>{fields.map(field =>
    <Field key={field.key} label={field.label} desc={field.description}>
      <select className="settings-input" aria-label={field.label} value={field.value} onChange={event => {
        try {
          settings.setItem(field.key, event.target.value);
          window.dispatchEvent(new Event(appearanceEvent));
          onError("");
        } catch { onError("无法保存外观设置，请检查本地存储后重试。"); }
      }}>
        {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </Field>,
  )}</>;
}

export function WorkbenchAppearanceButton({ settings }: { settings: BrowserSettingsStore }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  return <>
    <button type="button" className="btn-icon" aria-label="外观设置" title="外观设置" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setError(""); setOpen(true); }}>
      <ToolbarIcon name="palette" />
    </button>
    {open && <WorkspaceDialog title="外观设置" onClose={() => setOpen(false)} previewBackdrop>
      <div className="workbench-editor-settings">
        {error && <p role="alert">{error}</p>}
        <WorkbenchAppearanceFields settings={settings} onError={setError} />
      </div>
    </WorkspaceDialog>}
  </>;
}
