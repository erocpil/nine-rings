import { usePanelPreferences } from "../../components/PanelPreferencesContext";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorAppearancePanel } from "../../components/EditorAppearancePanel";
import { EditorAppearanceField, EditorSettingsContent } from "../../components/EditorSettingsContent";
import { DocumentWorkspaceModeControl } from "../../components/DocumentWorkspaceModeControl";
import { Field } from "../../components/SettingsFields";
import { SettingsNumberInput } from "../../components/SettingsNumberInput";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { useWorkspaceLayout } from "../../hooks/useWorkspaceLayout";
import { DEFAULT_CONFIG } from "../../lib/storage/types";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import type { AppConfig } from "../../types/models";
import { WorkbenchAppearanceFields } from "./Palette";
import { GitSettingsField } from "./git/settings";
import { DEFAULT_TYPOGRAPHY, saveWorkbenchTypography, type WorkbenchTypography } from "./typography";
import { readWorkbenchEditorSettings, saveWorkbenchEditorSettings, WORKBENCH_TAB_WIDTH, type WorkbenchEditorSettings } from "./editor-settings";

const sections = ["外观与排版", "文件标签", "面板与布局", "编辑行为", "集成"] as const;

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
  const contents = useRef<HTMLDivElement>(null);
  const [matches, setMatches] = useState<readonly string[]>(sections);
  useLayoutEffect(() => {
    const terms = query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/);
    const found: string[] = [];
    for (const group of contents.current?.querySelectorAll<HTMLElement>("[data-editor-settings-section]") ?? []) {
      const name = group.dataset.editorSettingsSection ?? "";
      const fields = [...group.querySelectorAll<HTMLElement>("[data-settings-label]")];
      const hasMatch = fields.map(field => {
        const searchable = [name, field.dataset.settingsLabel, field.querySelector(".settings-desc")?.textContent].join(" ").normalize("NFKC").toLocaleLowerCase();
        const visible = terms.every(term => searchable.includes(term));
        field.hidden = !visible;
        return visible;
      }).some(Boolean);
      group.hidden = !hasMatch;
      if (hasMatch) found.push(name);
    }
    setMatches(found);
    if (contents.current) contents.current.scrollTop = 0;
  }, [query, draft, workspaceSettings]);
  const { updateWorkspace } = usePanelPreferences();
  const { panelsSide } = useWorkspaceLayout();
  const editorConfig = { ...DEFAULT_CONFIG, ...typography, ...config, interface_style: "classic" as const };
  const update = (save: () => void) => {
    try { save(); setError(""); }
    catch { setError("无法保存编辑器设置，请检查本地存储后重试。"); }
  };
  const closeAppearance = () => setDraft(null);
  const tabWidth = config.tab_width_chars;
  const changeTabWidth = (width: number) => update(() => {
    saveWorkbenchEditorSettings(store, readWorkbenchEditorSettings(store), { tab_width_chars: width });
  });

  if (draft) return createPortal(<EditorAppearancePanel
      config={{ ...editorConfig, ...draft }}
      dirty={Object.keys(draft).some(key => draft[key as keyof WorkbenchTypography] !== typography[key as keyof WorkbenchTypography])}
      sourceFontFamily={draft.source_font_family ?? typography.source_font_family}
      onSourceFontChange={value => setDraft(current => ({ ...current, source_font_family: value }))}
      appearanceDefaults={DEFAULT_TYPOGRAPHY}
      onClose={closeAppearance}
      onUpdate={(patch: Partial<AppConfig>) => setDraft(current => ({ ...current, ...patch }))}
      onApply={async display => {
        saveWorkbenchTypography(store, { ...typography, ...draft }, display);
        closeAppearance();
      }}
    />, document.body);

  return <WorkspaceDialog title="编辑器设置" onClose={onClose} previewBackdrop className="workbench-editor-settings-dialog">
    <div className="workbench-editor-settings-navigation">
      <input type="search" className="settings-input" aria-label="查找编辑器设置" placeholder="查找编辑器设置" value={query} onChange={event => setQuery(event.target.value)} />
      <nav aria-label="编辑器设置分组">{sections.filter(name => name !== "集成" || workspaceSettings).map(name =>
        <button type="button" key={name} disabled={!matches.includes(name)} onClick={() => {
          const box = contents.current;
          const section = Array.from(box?.children ?? []).find(child => (child as HTMLElement).dataset.editorSettingsSection === name);
          if (box && section) box.scrollTop += section.getBoundingClientRect().top - box.getBoundingClientRect().top;
        }}>{name}</button>)}</nav>
    </div>
    {error && <p className="workbench-editor-settings-error" role="alert">{error}</p>}
    <div ref={contents} className="workbench-editor-settings">
      {!matches.length && <p role="status">没有匹配的设置。</p>}
      <section data-editor-settings-section="外观与排版" aria-label="外观与排版"><h3>外观与排版</h3>
        <WorkbenchAppearanceFields editor={standalone} settings={store} onError={setError} />
        <EditorAppearanceField config={editorConfig} openAppearance={() => setDraft({})} />
      </section>
      <section data-editor-settings-section="文件标签" aria-label="文件标签"><h3>文件标签</h3>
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
            onChange={event => update(() => { saveWorkbenchEditorSettings(store, readWorkbenchEditorSettings(store), { shrink_short_tabs: event.target.value === "shrink" }); })}>
            <option value="fixed">保持指定宽度</option>
            <option value="shrink">按名称收缩</option>
          </select>
        </Field>
      </section>
      <section data-editor-settings-section="面板与布局" aria-label="面板与布局"><h3>面板与布局</h3>
        <Field label="固定面板布局" desc="文档布局可同时固定多个面板；紧凑布局默认一次固定一个。拖拽形成的自定义布局优先，恢复默认面板布局可清除自定义排列。">
          <DocumentWorkspaceModeControl origin="local" label="固定面板布局模式" onError={setError} />
        </Field>
        <Field label="默认停靠位置" desc="适用于沿用默认位置的阅读面板。可拖动面板标题或使用右键菜单单独指定位置。">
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
      </section>
      <section data-editor-settings-section="编辑行为" aria-label="编辑行为"><h3>编辑行为</h3>
        <EditorSettingsContent config={editorConfig}
          update={patch => update(() => { saveWorkbenchEditorSettings(store, readWorkbenchEditorSettings(store), patch); })} />
      </section>
      {workspaceSettings && <section data-editor-settings-section="集成" aria-label="集成"><h3>集成</h3>
        <GitSettingsField settings={workspaceSettings} onError={setError} />
      </section>}
    </div>
  </WorkspaceDialog>;
}
