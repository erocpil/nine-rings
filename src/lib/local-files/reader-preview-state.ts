import type { BrowserSettingsStore } from "./browser-workspace-contract";
export const READER_PREVIEW_STATE_KEY = "nr:file-browser-reading";
export const READER_PREVIEW_STATE_BUDGET = 64 * 1024;
export interface EpubAnchor {
  textOffset?: number;
  column?: number;
}
export function readEpubAnchor(value?: EpubAnchor): EpubAnchor {
  const offset = value?.textOffset, column = value?.column;
  return {
    ...(offset !== undefined && Number.isSafeInteger(offset) && offset >= 0 && offset <= 1e8 ? { textOffset: offset } : {}),
    ...(column !== undefined && Number.isSafeInteger(column) && column >= 1 && column <= 1e6 ? { column } : {}),
  };
}
export interface ReaderPreviewState extends EpubAnchor {
  fingerprint: string;
  continuous?: boolean;
  page: number;
  zoom: number;
  top: number;
  left: number;
  font: number;
}
const finite = (v: unknown, fallback: number, max: number) =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.max(0, Math.min(max, v))
    : fallback;
function records(
  store: BrowserSettingsStore,
): Record<string, ReaderPreviewState> {
  try {
    const raw = store.getItem(READER_PREVIEW_STATE_KEY);
    if (!raw || raw.length > READER_PREVIEW_STATE_BUDGET) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}
export function readReaderPreviewState(
  store: BrowserSettingsStore,
  identity: string,
  fingerprint: string,
): ReaderPreviewState {
  const value = records(store)[identity];
  const source = value?.fingerprint === fingerprint ? value : undefined;
  return {
    fingerprint,
    ...readEpubAnchor(source),
    page: Math.max(1, Math.floor(finite(source?.page, 1, 100000))),
    zoom: finite(source?.zoom, 0, 4),
    top:
      source?.continuous === true &&
      typeof source.top === "number" &&
      Number.isFinite(source.top)
        ? Math.max(-10000000, Math.min(10000000, source.top))
        : finite(source?.top, 0, 10000000),
    ...(source?.continuous === true ? { continuous: true } : {}),
    left: finite(source?.left, 0, 100000),
    font: Math.max(75, finite(source?.font, 100, 200)),
  };
}
export function saveReaderPreviewState(
  store: BrowserSettingsStore,
  identity: string,
  value: ReaderPreviewState,
) {
  if (identity.length > 8192) throw Error("阅读路径过长");
  const entries = Object.entries(records(store))
    .filter(([key]) => key !== identity)
    .slice(-31);
  const json = JSON.stringify(
    Object.fromEntries([...entries, [identity, value]]),
  );
  if (json.length > READER_PREVIEW_STATE_BUDGET)
    throw Error("阅读状态超过预算");
  store.setItem(READER_PREVIEW_STATE_KEY, json);
}
