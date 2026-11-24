import { editorDisplayKey } from "./local-files/editor-display-storage";

const KEY = "nr:codeBlockHeightPercent";
const EVENT = "nine-rings:block-display-change";
export const BLOCK_WORKSPACE_DISPLAY_EVENT = "nine-rings:block-workspace-display-change";
export type StatusBarIdleGlowIntensity = "soft" | "balanced" | "prominent";
export type SourceFoldConnectorStyle = "solid" | "dashed" | "dotted" | "none";
export type SourceFoldConnectorWidth = 1 | 2 | 3 | 4;
export type SourceFoldConnectorOpacity = 25 | 50 | 75 | 100;
export type WorkspacePreferences = { renderedFoldGutter?: boolean; sourceLineNumbers?: boolean; sourceFoldGutter?: boolean; sourceFoldConnectorStyle?: SourceFoldConnectorStyle; sourceFoldConnectorWidth?: SourceFoldConnectorWidth; sourceFoldConnectorOpacity?: SourceFoldConnectorOpacity; sourceWhitespace?: boolean; quoteAlertColors?: "semantic" | "style"; mermaidDisplay?: "fit" | "scroll"; fontSize?: number; tabSize?: number; sourceIndentStyle?: "tabs" | "spaces"; whitespace?: "off" | "all" | "abnormal"; lineNumbers?: boolean; wrap?: boolean; listFollowupIndent?: boolean; statusBarInFocus?: boolean; statusBarTotals?: boolean; statusBarIdleGlow?: boolean; statusBarIdleDelaySeconds?: 15 | 30 | 60 | 120; statusBarIdleGlowIntensity?: StatusBarIdleGlowIntensity; sourceMicroRendering?: boolean; sourceSyntaxHighlighting?: boolean; relativeBlockNumbers?: boolean; relativeSourceLineNumbers?: boolean; relativeBlockNumberAlignment?: "left" | "right"; relativeSourceLineNumberAlignment?: "left" | "right" };
const WORKSPACE_KEY = "nr:blockWorkspaceDisplay";
const CODE_LINE_NUMBERS_KEY = "nr:codeLineNumbers";
export const BLOCK_DISPLAY_STORAGE_KEYS = [KEY, WORKSPACE_KEY, CODE_LINE_NUMBERS_KEY, "nr:vim-config"] as const;
export function codeLineNumbersEnabled(): boolean {
  try {
    const saved = localStorage.getItem(editorDisplayKey(CODE_LINE_NUMBERS_KEY));
    if (saved !== null) return saved === "true";
    return JSON.parse(localStorage.getItem(editorDisplayKey(WORKSPACE_KEY)) ?? "{}").lineNumbers === true;
  } catch { return false; }
}
export function blockWorkspacePreferences(): WorkspacePreferences {
  const preferences: WorkspacePreferences = { lineNumbers: codeLineNumbersEnabled() };
  try {
    const legacyTab = Number(localStorage.getItem(editorDisplayKey("nr:vim-config"))?.match(/(?:^|\n)\s*set\s+tabstop=(\d+)/)?.[1]);
    if (Number.isInteger(legacyTab) && legacyTab >= 1 && legacyTab <= 16) preferences.tabSize = legacyTab;
    const parsed: unknown = JSON.parse(localStorage.getItem(editorDisplayKey(WORKSPACE_KEY)) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return preferences;
    const value = parsed as Record<string, unknown>;
    if (value.quoteAlertColors === "semantic" || value.quoteAlertColors === "style") preferences.quoteAlertColors = value.quoteAlertColors;
    if (typeof value.fontSize === "number" && value.fontSize >= 12 && value.fontSize <= 32) preferences.fontSize = value.fontSize;
    if (typeof value.tabSize === "number" && Number.isInteger(value.tabSize) && value.tabSize >= 1 && value.tabSize <= 16) preferences.tabSize = value.tabSize;
    if (value.sourceIndentStyle === "tabs" || value.sourceIndentStyle === "spaces") preferences.sourceIndentStyle = value.sourceIndentStyle;
    if (value.whitespace === "off" || value.whitespace === "all" || value.whitespace === "abnormal") preferences.whitespace = value.whitespace;
    if (value.mermaidDisplay === "fit" || value.mermaidDisplay === "scroll") preferences.mermaidDisplay = value.mermaidDisplay;
    if (typeof value.wrap === "boolean") preferences.wrap = value.wrap;
    if (typeof value.statusBarInFocus === "boolean") preferences.statusBarInFocus = value.statusBarInFocus;
    if (typeof value.statusBarTotals === "boolean") preferences.statusBarTotals = value.statusBarTotals;
    if (typeof value.statusBarIdleGlow === "boolean") preferences.statusBarIdleGlow = value.statusBarIdleGlow;
    if (value.statusBarIdleDelaySeconds === 15 || value.statusBarIdleDelaySeconds === 30 || value.statusBarIdleDelaySeconds === 60 || value.statusBarIdleDelaySeconds === 120) preferences.statusBarIdleDelaySeconds = value.statusBarIdleDelaySeconds;
    if (value.statusBarIdleGlowIntensity === "soft" || value.statusBarIdleGlowIntensity === "balanced" || value.statusBarIdleGlowIntensity === "prominent") preferences.statusBarIdleGlowIntensity = value.statusBarIdleGlowIntensity;
    if (typeof value.sourceSyntaxHighlighting === "boolean") preferences.sourceSyntaxHighlighting = value.sourceSyntaxHighlighting;
    if (typeof value.sourceMicroRendering === "boolean") preferences.sourceMicroRendering = value.sourceMicroRendering;
    if (value.relativeBlockNumberAlignment === "left" || value.relativeBlockNumberAlignment === "right") preferences.relativeBlockNumberAlignment = value.relativeBlockNumberAlignment;
    if (value.relativeSourceLineNumberAlignment === "left" || value.relativeSourceLineNumberAlignment === "right") preferences.relativeSourceLineNumberAlignment = value.relativeSourceLineNumberAlignment;
    if (typeof value.relativeBlockNumbers === "boolean") preferences.relativeBlockNumbers = value.relativeBlockNumbers;
    if (typeof value.relativeSourceLineNumbers === "boolean") preferences.relativeSourceLineNumbers = value.relativeSourceLineNumbers;
    if (typeof value.sourceLineNumbers === "boolean") preferences.sourceLineNumbers = value.sourceLineNumbers;
    if (typeof value.renderedFoldGutter === "boolean") preferences.renderedFoldGutter = value.renderedFoldGutter;
    if (typeof value.sourceFoldGutter === "boolean") preferences.sourceFoldGutter = value.sourceFoldGutter;
    if (value.sourceFoldConnectorStyle === "solid" || value.sourceFoldConnectorStyle === "dashed" || value.sourceFoldConnectorStyle === "dotted" || value.sourceFoldConnectorStyle === "none") preferences.sourceFoldConnectorStyle = value.sourceFoldConnectorStyle;
    if (value.sourceFoldConnectorWidth === 1 || value.sourceFoldConnectorWidth === 2 || value.sourceFoldConnectorWidth === 3 || value.sourceFoldConnectorWidth === 4) preferences.sourceFoldConnectorWidth = value.sourceFoldConnectorWidth;
    if (value.sourceFoldConnectorOpacity === 25 || value.sourceFoldConnectorOpacity === 50 || value.sourceFoldConnectorOpacity === 75 || value.sourceFoldConnectorOpacity === 100) preferences.sourceFoldConnectorOpacity = value.sourceFoldConnectorOpacity;
    if (typeof value.sourceWhitespace === "boolean") preferences.sourceWhitespace = value.sourceWhitespace;
    if (typeof value.listFollowupIndent === "boolean") preferences.listFollowupIndent = value.listFollowupIndent;
    return preferences;
  } catch { return preferences; }
}
export function saveBlockWorkspacePreferences(patch: WorkspacePreferences) {
  try {
    if (patch.lineNumbers !== undefined) localStorage.setItem(editorDisplayKey(CODE_LINE_NUMBERS_KEY), String(patch.lineNumbers));
    localStorage.setItem(editorDisplayKey(WORKSPACE_KEY), JSON.stringify({ ...blockWorkspacePreferences(), ...patch }));
  }
  catch { /* Display controls remain usable if local storage is unavailable. */ }
  apply();
  window.dispatchEvent(new Event(BLOCK_WORKSPACE_DISPLAY_EVENT));
}
export function codeBlockHeightPercent() {
  const value = Number(localStorage.getItem(editorDisplayKey(KEY)));
  return [40, 50, 60, 80, 100].includes(value) ? value : 50;
}
function apply() {
  const scrollDiagrams = blockWorkspacePreferences().mermaidDisplay === "scroll";
  document.documentElement.style.setProperty("--mermaid-inline-max-width", scrollDiagrams ? "none" : "100%");
  document.documentElement.style.setProperty("--mermaid-inline-max-height", scrollDiagrams ? "60dvh" : "none");
  document.documentElement.style.setProperty("--list-followup-indent-enabled", blockWorkspacePreferences().listFollowupIndent === false ? "0" : "1");
  document.documentElement.style.setProperty("--code-tab-size", String(blockWorkspacePreferences().tabSize ?? 4));
  document.documentElement.style.setProperty("--code-block-height", `calc(var(--app-viewport-height, 100dvh) * ${codeBlockHeightPercent() / 100})`);
}
export function setCodeBlockHeightPercent(value: number) {
  if (![40, 50, 60, 80, 100].includes(value)) return;
  localStorage.setItem(editorDisplayKey(KEY), String(value));
  apply();
  window.dispatchEvent(new Event(EVENT));
}

/** Commit both display preferences before notifying any live editor. */
export function commitBlockDisplaySettings(preferences: WorkspacePreferences, height: number) {
  if (![40, 50, 60, 80, 100].includes(height)) throw new Error("无效的代码块高度");
  const previous = [WORKSPACE_KEY, KEY, CODE_LINE_NUMBERS_KEY].map(editorDisplayKey).map(key => [key, localStorage.getItem(key)] as const);
  try {
    localStorage.setItem(editorDisplayKey(WORKSPACE_KEY), JSON.stringify(preferences));
    localStorage.setItem(editorDisplayKey(KEY), String(height));
    if (preferences.lineNumbers !== undefined) localStorage.setItem(editorDisplayKey(CODE_LINE_NUMBERS_KEY), String(preferences.lineNumbers));
  } catch (error) {
    try {
      for (const [key, value] of previous) {
        if (localStorage.getItem(key) === value) continue;
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    } catch {
      throw new Error("本机显示设置保存及回滚失败，请检查存储权限并重新打开设置核对。");
    }
    throw error;
  }
  apply();
  window.dispatchEvent(new Event(BLOCK_WORKSPACE_DISPLAY_EVENT));
  window.dispatchEvent(new Event(EVENT));
}
export function watchBlockDisplaySettings() {
  apply();
  window.addEventListener("storage", apply);
  return () => window.removeEventListener("storage", apply);
}

/** Shared status-menu action; source and rendered gutters keep independent preferences. */
export function foldGutterVisibilityAction(target: "source" | "rendered", visible: boolean) {
  return { label: "显示折叠图标", group: "折叠", checked: visible, keepOpen: true,
    run: () => saveBlockWorkspacePreferences(target === "source" ? { sourceFoldGutter: !visible } : { renderedFoldGutter: !visible }) };
}
