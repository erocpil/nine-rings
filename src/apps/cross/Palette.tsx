import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNativeMenuActions } from "../../hooks/useNativeMenuActions";
import { Field } from "../../components/SettingsFields";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { applyInterfaceAppearance, INTERFACE_STYLES, normalizeInterfaceStyle } from "../../lib/interface-style";
import "../../styles/editor-settings-groups.css";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";

const appearanceEvent = "cross:palette";
const colorOptions = [{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }] as const;
const widthOptions = [{ value: "wide", label: "宽幅" }, { value: "standard", label: "标准" }, { value: "narrow", label: "窄幅" }] as const;
const fontOptions = [
  { value: "system", label: "系统默认", family: 'system-ui, sans-serif' },
  { value: "sans", label: "无衬线", family: 'Arial, "Noto Sans CJK SC", sans-serif' },
  { value: "serif", label: "衬线", family: 'Georgia, "Noto Serif CJK SC", serif' },
  { value: "mono", label: "等宽", family: 'ui-monospace, "Cascadia Mono", monospace' },
] as const;
const sizeOptions = [12, 13, 14, 15, 16, 17, 18, 19, 20].map(size => ({ value: String(size), label: `${size} px` }));
const iconSizeOptions = [
  { value: "linked", label: "跟随界面字号" },
  ...[12, 14, 16, 18, 20, 22].map(size => ({ value: String(size), label: `${size} px` })),
];
const keys = { font: "interface-font", size: "interface-font-size", icons: "toolbar-icon-size", style: "interface-style", color: "interface-color-mode", width: "text-width" } as const;

export const APPEARANCE_STORAGE_KEYS = [...Object.values(keys), "palette", "dark"];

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
  const font = useSyncExternalStore(subscribeAppearance, () =>
    fontOptions.find(option => option.value === readSetting(settings, keys.font)) ?? fontOptions[0],
  );
  const size = useSyncExternalStore(subscribeAppearance, () =>
    sizeOptions.find(option => option.value === readSetting(settings, keys.size))?.value ?? "14",
  );
  const icons = useSyncExternalStore(subscribeAppearance, () =>
    iconSizeOptions.find(option => option.value === readSetting(settings, keys.icons))?.value ?? "linked",
  );
  return { style, color, width, font, size, icons };
}

export function useWorkbenchAppearance(settings: BrowserSettingsStore) {
  const { style, color, width, font, size, icons } = useWorkbenchAppearanceSetting(settings);
  useLayoutEffect(() => {
    document.documentElement.dataset.workbenchPalette = style === "classic" ? color : style;
    applyInterfaceAppearance({ interface_style: style, interface_color_mode: color, theme: color });
  }, [style, color]);
  useLayoutEffect(() => {
    document.documentElement.dataset.textWidth = width;
  }, [width]);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--workbench-ui-font", font.family);
    document.documentElement.style.setProperty("--workbench-ui-font-size", `${size}px`);
    document.documentElement.style.setProperty("--workbench-toolbar-icon-size", `${icons === "linked" ? Number(size) + 2 : icons}px`);
  }, [font, size, icons]);
}

export function WorkbenchAppearanceFields({ settings, onError, editor = false }: {
  settings: BrowserSettingsStore;
  onError: (message: string) => void;
  editor?: boolean;
}) {
  const { style, color, width, font, size, icons } = useWorkbenchAppearanceSetting(settings);
  const fields = [
    { key: keys.style, label: "界面风格", description: editor ? "应用于独立 Editor。" : "应用于文件浏览、内嵌预览和手册窗口。", value: style, options: INTERFACE_STYLES },
    { key: keys.color, label: "配色", description: "为当前风格选择浅色或深色。", value: color, options: colorOptions },
    { key: keys.font, label: "界面字体", description: "应用于界面文字。正文使用编辑器排版设置。", value: font.value, options: fontOptions },
    { key: keys.size, label: "界面字号", description: "调整菜单、标签和界面说明的文字大小。", value: size, options: sizeOptions },
    { key: keys.icons, label: "工具栏图标大小", description: "可跟随当前界面字号，也可以选择固定尺寸。", value: icons, options: iconSizeOptions },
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

export function WorkbenchAppearanceButton({ settings, menuActive = false, extraFields }: {
  settings: BrowserSettingsStore; menuActive?: boolean; extraFields?: (onError: (message: string) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const showSettings = () => { setError(""); setOpen(true); };
  useNativeMenuActions({ "workbench.settings": { run: showSettings } }, menuActive && !open);
  return <>
    <button type="button" className="btn-icon" aria-label="Cross 设置" title="Cross 设置" aria-haspopup="dialog" aria-expanded={open} onClick={showSettings}>
      <ToolbarIcon name="sliders" />
    </button>
    {open && <WorkspaceDialog title="Cross 设置" onClose={() => setOpen(false)} previewBackdrop className="workbench-browser-settings">
      {error && <p className="workbench-editor-settings-error" role="alert">{error}</p>}
      <div className="editor-settings-groups" data-scroll>
        <section aria-label="外观">
          <h3>外观</h3>
          <WorkbenchAppearanceFields settings={settings} onError={setError} />
        </section>
        {extraFields && <section aria-label="集成">
          <h3>集成</h3>
          {extraFields(setError)}
        </section>}
      </div>
    </WorkspaceDialog>}
  </>;
}
