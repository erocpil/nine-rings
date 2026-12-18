// ── App 级快捷键：纯函数（无副作用，可独立单测）──
export const SELECT_FOCUSED_CONTENT_EVENT = "nr:select-focused-content";

/** 最小键盘事件接口，供纯函数与测试复用（不依赖 DOM） */
export interface ShortcutKeyEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function isInputMethodKey(event: Pick<KeyboardEvent, "isComposing" | "keyCode" | "getModifierState">): boolean {
  return event.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph");
}

export function isMacPlatform(platform = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/** Keep window hiding distinct from Command+W, which closes the current file. */
export function isCloseToTrayShortcut(
  e: ShortcutKeyEvent,
  platform?: string,
): boolean {
  return isMacPlatform(platform)
    && e.key.toLowerCase() === "w"
    && e.metaKey
    && !e.ctrlKey
    && !e.altKey
    && e.shiftKey;
}

/** macOS uses Command for app actions; Control belongs to native text editing. */
export function isPrimaryShortcutModifier(e: Pick<ShortcutKeyEvent, "ctrlKey" | "metaKey">, platform?: string): boolean {
  return isMacPlatform(platform) ? e.metaKey : e.ctrlKey || e.metaKey;
}

/** Prefer the layout's Latin letter. Other layouts and Option symbols can use the physical key. */
export function shortcutLetter(event: Pick<ShortcutKeyEvent, "key" | "code">): string | undefined {
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  return event.code && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : undefined;
}

export function matchesShortcutLetter(event: Pick<ShortcutKeyEvent, "key" | "code">, letter: string): boolean {
  return shortcutLetter(event) === letter;
}

export function isSelectAllShortcut(
  event: ShortcutKeyEvent & Pick<KeyboardEvent, "isComposing" | "keyCode">,
  platform?: string,
): boolean {
  return !event.isComposing && event.keyCode !== 229 && !event.shiftKey && !event.altKey &&
    (isMacPlatform(platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    matchesShortcutLetter(event, "a");
}

/** Keep Cocoa text commands out of system-wide configurable hotkeys. */
export function isMacTextEditingShortcut(shortcut: string, platform?: string): boolean {
  if (!isMacPlatform(platform)) return false;
  const parts = shortcut.toLowerCase().replace(/\s+/g, "").split("+");
  return parts.some(part => part === "ctrl" || part === "control")
    && parts.every(part => ["ctrl", "control", "shift"].includes(part) || /^[abdefhklnoptvy]$/.test(part))
    && parts.filter(part => /^[abdefhklnoptvy]$/.test(part)).length === 1;
}

export type ShortcutAction =
  | "fullscreen"
  | "openSettings"
  | "openQuickSwitcher"
  | "focusSearch"
;

/** F 搜索/翻页组合固定留给编辑器，不能注册成系统级全局热键。 */
export function isDocumentFindShortcut(shortcut: string): boolean {
  const normalized = shortcut.replace(/\s+/g, "").toLowerCase();
  return [
    "commandorcontrol+f",
    "control+f",
    "ctrl+f",
    "command+f",
    "cmd+f",
    "meta+f",
    "alt+f",
  ].includes(normalized);
}

/** 查找使用 Cmd+F 或 Alt+F；Ctrl+F 留给 macOS 文本移动或 Vim 翻页。 */
export function isDocumentFindKeyEvent(e: ShortcutKeyEvent): boolean {
  if (!matchesShortcutLetter(e, "f") || e.shiftKey) return false;
  return (e.metaKey && !e.ctrlKey && !e.altKey) || (e.altKey && !e.ctrlKey && !e.metaKey);
}

/** 跳转快捷键固定留给当前编辑器，避免全局快捷键抢占。 */
export function isEditorLineJumpShortcut(shortcut: string): boolean {
  return /^(alt|cmd|command|meta|ctrl|control|commandorcontrol)\+g$/.test(shortcut.replace(/\s+/g, "").toLowerCase());
}

/** 识别编辑器内跳转行号按键；code 可规避 Windows 键盘布局差异。 */
export function isEditorLineJumpKeyEvent(e: ShortcutKeyEvent, platform?: string): boolean {
  return matchesShortcutLetter(e, "g") && !e.shiftKey && (
    (e.altKey && !e.ctrlKey && !e.metaKey)
    || (!e.altKey && !(e.ctrlKey && e.metaKey) && isPrimaryShortcutModifier(e, platform))
  );
}

/**
 * 将一次按键解析为 App 级快捷键动作。
 * 返回 null 表示该按键不属于 App 级快捷键（应放行给编辑器/浏览器）。
 */
export function resolveShortcut(e: ShortcutKeyEvent, platform?: string): ShortcutAction | null {
  // macOS 原生全屏快捷键。要求 Ctrl 与 Command 同时按下，避免占用
  // 编辑器常用的 Cmd+F / Ctrl+F。
  if (
    e.key.toLocaleLowerCase() === "f"
    && e.ctrlKey
    && e.metaKey
    && !e.shiftKey
    && !e.altKey
  ) {
    return "fullscreen";
  }
  // F11：全屏切换（Tauri 桌面端；Web 由浏览器原生处理）
  if (e.key === "F11" && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    return "fullscreen";
  }
  // Alt+, ：设置（在 Ctrl 守卫之前，不依赖 ctrlKey）
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "Comma" || e.key === ",")) {
    return "openSettings";
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyE" || e.key.toLowerCase() === "e")) {
    return "focusSearch"; // Alt+E 搜索
  }
  const ctrl = isPrimaryShortcutModifier(e, platform);
  if (!ctrl) return null;
  if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
    return "openQuickSwitcher";
  }
  if (e.shiftKey) {
    const k = e.key.toLowerCase();
    if (k === "f") return "focusSearch"; // Ctrl+Shift+F 全局搜索
    return null; // 其余 Ctrl+Shift 组合留给编辑器内置快捷键
  }
  return null;
}

/** 判断事件目标是否位于可编辑元素（input / textarea / contenteditable）内 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const t = target as { isContentEditable?: boolean; tagName?: string };
  if (t.isContentEditable) return true;
  const tag = (t.tagName ?? "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select";
}

/**
 * 判断一次按键是否应因焦点落在可编辑元素内而被忽略。
 *
 * 语义：带 Ctrl/Meta/Alt 修饰的组合键为全局快捷键，始终生效；
 * 功能键（F1–F12）不属于输入字符，也不受影响；
 * 仅无修饰键的单字符键在输入框 / 编辑器聚焦时被忽略，避免与输入冲突。
 * 当前 App 级快捷键均带修饰键或为 F11，故该守卫不改变现有行为，为将来预留。
 */
export function shouldIgnoreShortcut(e: ShortcutKeyEvent, target: unknown): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (/^F\d+$/.test(e.key)) return false;
  return isEditableTarget(target);
}
