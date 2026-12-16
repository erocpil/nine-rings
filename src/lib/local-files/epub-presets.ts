import type { BrowserSettingsStore } from "./browser-workspace-contract";
import type { ReaderExtras } from "./reader-extras";

export const EPUB_PRESETS_KEY = "nr:file-browser-epub-presets";
export const EPUB_PRESET_LIMIT = 16;
export const EPUB_FONT_SIZES = [75, 100, 125, 150, 175, 200];
export const EPUB_LINE_HEIGHTS = [1.4, 1.6, 1.75, 2, 2.2];
export const EPUB_MARGINS = [2, 5, 8, 12];
export interface EpubTypography extends Pick<ReaderExtras, "theme" | "lineHeight" | "margin"> {
  font: number;
  background?: string;
}
export interface EpubPreset extends EpubTypography { name: string }

function presetName(value: unknown) {
  if (typeof value !== "string") throw Error("请输入预设名称。");
  const name = value.trim().normalize("NFC");
  if (!name || name.length > 40 || /[\r\n\t]/.test(name)) throw Error("预设名称需为 1 至 40 个字符。");
  return name;
}

function normalize(preset: EpubPreset): EpubPreset {
  const name = presetName(preset?.name);
  const { font, lineHeight, margin, theme, background } = preset;
  if (!EPUB_FONT_SIZES.includes(font) || !EPUB_LINE_HEIGHTS.includes(lineHeight) ||
      !EPUB_MARGINS.includes(margin) || !["light", "sepia", "dark"].includes(theme) ||
      (background !== undefined && (typeof background !== "string" || !/^#[\da-f]{6}$/i.test(background))))
    throw Error("预设包含不支持的排版值。");
  return { name, font, lineHeight, margin, theme, ...(background ? { background } : {}) };
}

export function readEpubPresets(store: BrowserSettingsStore): EpubPreset[] {
  const raw = store.getItem(EPUB_PRESETS_KEY);
  if (raw === null) return [];
  if (raw.length > 8192) throw Error("排版预设记录过大。");
  const values: unknown = JSON.parse(raw);
  if (!Array.isArray(values) || values.length > EPUB_PRESET_LIMIT) throw Error("排版预设记录无效。");
  const list = values.map(normalize);
  if (new Set(list.map(item => item.name)).size !== list.length) throw Error("排版预设名称重复。");
  return list;
}

export function addEpubPreset(store: BrowserSettingsStore, preset: EpubPreset) {
  const existing = readEpubPresets(store);
  const value = normalize(preset);
  if (existing.some(item => item.name === value.name)) throw Error("已有同名预设，请换个名称。");
  if (existing.length >= EPUB_PRESET_LIMIT) throw Error(`最多保存 ${EPUB_PRESET_LIMIT} 个排版预设。`);
  const next = [...existing, value];
  store.setItem(EPUB_PRESETS_KEY, JSON.stringify(next));
  return next;
}

export function removeEpubPreset(store: BrowserSettingsStore, target: EpubPreset) {
  const existing = readEpubPresets(store);
  const expected = normalize(target);
  if (!existing.some(item => JSON.stringify(item) === JSON.stringify(expected)))
    throw Error("排版预设已变化，请重新打开阅读设置。");
  const next = existing.filter(item => item.name !== expected.name);
  store.setItem(EPUB_PRESETS_KEY, JSON.stringify(next));
  return next;
}
