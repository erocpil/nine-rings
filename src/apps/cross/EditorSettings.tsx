import { usePanelPreferences } from "../../components/PanelPreferencesContext";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorAppearancePanel } from "../../components/EditorAppearancePanel";
import { EditorAppearanceField, EditorSettingsContent } from "../../components/EditorSettingsContent";
import { EditorSettingsGroups } from "../../components/EditorSettingsGroups";
import { DocumentWorkspaceModeControl } from "../../components/DocumentWorkspaceModeControl";
import { Field } from "../../components/SettingsFields";
import { SettingsNumberInput } from "../../components/SettingsNumberInput";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { useWorkspaceLayout } from "../../hooks/useWorkspaceLayout";
import { DEFAULT_CONFIG } from "../../lib/storage/types";
import { isTauriRuntime } from "../../lib/runtime";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import type { AppConfig } from "../../types/models";
import { copyToClipboard } from "../../lib/clipboard";
import { headingTraceCount, headingTraceReport } from "../../lib/heading-input-trace";
import { WorkbenchAppearanceFields } from "./Palette";
import { GitSettingsField } from "./git/settings";
import { DEFAULT_TYPOGRAPHY, saveWorkbenchTypography, type WorkbenchTypography } from "./typography";
import { readWorkbenchEditorSettings, saveWorkbenchEditorSettings, WORKBENCH_TAB_WIDTH, type WorkbenchEditorSettings } from "./editor-settings";

function HeadingInputTraceField({ onError }: { onError: (message: string) => void }) {
  const [count] = useState(headingTraceCount);
  const [copied, setCopied] = useState(false);
  return <Field label="标题输入诊断" desc="记录本窗口最近 3 次在渲染编辑中输入“# ”后一分钟内的按键、输入法事件和相邻段落片段，仅保存在内存中，用于排查输入法问题。">
    <button type="button" className="settings-btn-secondary" disabled={!count} onClick={() => {
      void copyToClipboard(headingTraceReport(), { reportFailure: true })
        .then(() => { setCopied(true); onError(""); }, () => onError("无法复制标题输入诊断记录。"));
    }}>{copied ? "已复制" : count ? "复制记录" : "暂无记录"}</button>
  </Field>;
}

export function WorkbenchEditorSettingsDialog({ typography, config, store, workspaceSettings, onClose, standalone }: {
  typography: WorkbenchTypography;
  standalone: boolean;
  config: WorkbenchEditorSettings;
  store: BrowserSettingsStore;
  workspaceSettings?: BrowserSettingsStore;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Partial<WorkbenchTypography> | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const { updateWorkspace } = usePanelPreferences();
  const { panelsSide } = useWorkspaceLayout();
  const editorConfig = { ...DEFAULT_CONFIG, ...typography, ...config, interface_style: "classic" as const };
  const update = (save: () => void) => {
    try { save(); setError(""); }
    catch { setError("无法保存编辑器设置，请检查本地存储后重试。"); }
  };
  const closeAppearance = () => setDraft(null);
  const tabWidth = config.tab_width_chars;
  const setPreference = (patch: Partial<WorkbenchEditorSettings>) => update(() => {
    saveWorkbenchEditorSettings(store, readWorkbenchEditorSettings(store), patch);
  });

  const changeTabWidth = (width: number) => setPreference({ tab_width_chars: width });
  const seconds = config.autosave_seconds;
  const setDelay = (value: number) => setPreference({ autosave_seconds: value });

  if (draft) return createPortal(<EditorAppearancePanel
      config={{ ...editorConfig, ...draft }}
      dirty={Object.keys(draft).some(key => draft[key as keyof WorkbenchTypography] !== typography[key as keyof WorkbenchTypography])}
      sourceFontFamily={draft.source_font_family ?? typography.source_font_family}
      onSourceFontChange={value => setDraft(current => ({ ...current, source_font_family: value }))}
      sourceFontSize={draft.source_font_size ?? typography.source_font_size}
      onSourceFontSizeChange={value => setDraft(current => ({ ...current, source_font_size: value }))}
      appearanceDefaults={DEFAULT_TYPOGRAPHY}
      onClose={closeAppearance}
      onUpdate={(patch: Partial<AppConfig>) => setDraft(current => ({ ...current, ...patch }))}
      onApply={async display => {
        saveWorkbenchTypography(store, { ...typography, ...draft }, display);
        closeAppearance();
      }}
    />, document.body);

  return <WorkspaceDialog title="编辑器设置" onClose={onClose} previewBackdrop className="workbench-editor-settings-dialog"
    initialFocusRef={search} subpage={page ? { title: page, onBack: () => setPage(null) } : undefined}>
    {error && <p className="workbench-editor-settings-error" role="alert">{error}</p>}
    <EditorSettingsGroups pages={{ active: page, open: setPage, search }} query={query} onQuery={setQuery} sections={[
      { name: "外观与排版", description: "界面风格、配色、字体、图标与正文排版", content: <>
        <WorkbenchAppearanceFields editor={standalone} settings={store} onError={setError} />
        <EditorAppearanceField config={editorConfig} openAppearance={() => setDraft({})} />
      </> },
      { name: "文件标签", description: "标签宽度与短文件名的显示方式", content: <>
        <Field label="文件标签宽度" desc={`按半角字符数计算，可填写 ${WORKBENCH_TAB_WIDTH.min}–${WORKBENCH_TAB_WIDTH.max} 的整数，默认 ${WORKBENCH_TAB_WIDTH.default}。悬停标签可查看完整文件名。`}>
          <div className="settings-stepper workbench-tab-width">
            <button type="button" className="settings-step-btn" aria-label="减小文件标签宽度"
              disabled={tabWidth <= WORKBENCH_TAB_WIDTH.min} onClick={() => changeTabWidth(tabWidth - 1)}>−</button>
            <SettingsNumberInput className="workbench-tab-width-input" label="文件标签宽度"
              value={tabWidth} min={WORKBENCH_TAB_WIDTH.min} max={WORKBENCH_TAB_WIDTH.max} onChange={changeTabWidth} />
            <button type="button" className="settings-step-btn" aria-label="增大文件标签宽度"
              disabled={tabWidth >= WORKBENCH_TAB_WIDTH.max} onClick={() => changeTabWidth(tabWidth + 1)}>+</button>
          </div>
        </Field>
        <Field label="短文件名标签" desc="收缩模式下，短文件名可占用更少空间，较长的标签仍以设置的宽度为上限。">
          <select className="settings-input" aria-label="短文件名标签" value={config.shrink_short_tabs ? "shrink" : "fixed"}
            onChange={event => setPreference({ shrink_short_tabs: event.target.value === "shrink" })}>
            <option value="fixed">保持指定宽度</option>
            <option value="shrink">按名称收缩</option>
          </select>
        </Field>
      </> },
      { name: "保存", description: "自动保存、恢复草稿与截图存储", content: <>
        <Field label="截图存储" desc="用于本地 Markdown 截屏和粘贴 PNG。独立图片立即写入，撤销正文会保留图片文件。">
          <select className="settings-input" aria-label="截图存储" value={config.screenshot_storage}
            onChange={event => setPreference({ screenshot_storage: event.target.value as WorkbenchEditorSettings["screenshot_storage"] })}>
            <option value="document">文档同名 .assets 目录</option>
            <option value="shared">共享 assets 目录</option>
            <option value="inline">内嵌 Base64</option>
          </select>
        </Field>
        <Field label="自动保存原文件" desc="从下一次编辑开始写入原文件。已写入的内容无法通过「放弃未保存修改」恢复。">
          <select className="settings-input" aria-label="自动保存原文件" value={config.autosave_mode}
            onChange={event => setPreference({ autosave_mode: event.target.value as WorkbenchEditorSettings["autosave_mode"] })}>
            <option value="off">关闭</option>
            <option value="delay">停止输入后</option>
            <option value="tab">切换文件标签时</option>
            <option value="blur">窗口失去焦点时</option>
          </select>
        </Field>
        <Field label="自动保存延迟" desc="停止输入后等待 1–60 秒。持续编辑时每 30 秒尝试保存，设置更长延迟时按该延迟执行。">
          <div className="settings-stepper workbench-tab-width">
            <button type="button" className="settings-step-btn" aria-label="减小自动保存延迟" disabled={seconds <= 1} onClick={() => setDelay(seconds - 1)}>−</button>
            <SettingsNumberInput className="workbench-tab-width-input" label="自动保存延迟（秒）" value={seconds} min={1} max={60} onChange={setDelay} />
            <button type="button" className="settings-step-btn" aria-label="增大自动保存延迟" disabled={seconds >= 60} onClick={() => setDelay(seconds + 1)}>+</button>
          </div>
        </Field>
        <Field label="远程文件自动保存" desc="允许按上方规则写入 SSH 远程文件。连接或保存失败时暂停，需手动保存。">
          <label className="settings-toggle editor-settings-toggle">
            <input type="checkbox" aria-label="远程文件自动保存" checked={config.autosave_remote}
              onChange={event => setPreference({ autosave_remote: event.target.checked })} />
            <span className="toggle-track" />
            <span className="toggle-label">{config.autosave_remote ? "开" : "关"}</span>
          </label>
        </Field>
        <Field label="自动暂存恢复草稿" desc="在本机保留未保存的编辑。关闭后意外退出可能丢失修改。未命名文件仍会暂存，文档库仍自动保存。">
          <label className="settings-toggle editor-settings-toggle">
            <input type="checkbox" aria-label="自动暂存恢复草稿" checked={config.automatic_drafts}
              onChange={event => setPreference({ automatic_drafts: event.target.checked })} />
            <span className="toggle-track" />
            <span className="toggle-label">{config.automatic_drafts ? "开" : "关"}</span>
          </label>
        </Field>
      </> },
      { name: "面板与布局", description: "固定面板布局与默认停靠位置", content: <>
        <Field label="固定面板布局" desc="文档布局可同时固定多个面板；紧凑布局默认一次固定一个。拖拽形成的自定义布局优先，恢复默认面板布局可清除自定义排列。">
          <DocumentWorkspaceModeControl origin="local" label="固定面板布局模式" onError={setError} />
        </Field>
        <Field label="默认停靠位置" desc="适用于沿用默认位置的目录、书签等阅读面板。文件树的位置单独保存。可拖动面板标题或使用右键菜单单独指定位置。">
          <div className="settings-radio-group">
            {([["left", "左侧"], ["right", "右侧"]] as const).map(([side, name]) => (
              <button key={side} type="button" className={`settings-radio ${panelsSide === side ? "active" : ""}`}
                aria-pressed={panelsSide === side}
                onClick={() => setError(updateWorkspace({ panelsSide: side }) ? "" : "默认停靠位置保存失败，请重试。")}>
                {name}
              </button>
            ))}
          </div>
        </Field>
      </> },
      { name: "编辑行为", description: "当前行高亮、编号、折叠、状态栏与右键菜单", content: <>
        <EditorSettingsContent config={editorConfig}
          update={patch => update(() => { saveWorkbenchEditorSettings(store, readWorkbenchEditorSettings(store), patch); })} />
        <HeadingInputTraceField onError={setError} />
      </> },
      ...(workspaceSettings && isTauriRuntime() ? [{ name: "集成", description: "Git Review 仓库和文件审阅", content: <GitSettingsField settings={workspaceSettings} onError={setError} /> }] : []),
    ]} />
  </WorkspaceDialog>;
}
