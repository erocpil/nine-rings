import type { BrowserSettingsStore } from "./browser-workspace-contract";
import { pdfSpread, type PdfSpread } from "./pdf-spread";
import { normalizePdfWidth } from "../reader-width";
import { readEpubAnchor, type EpubAnchor } from "./reader-preview-state";
export interface ReaderLocation extends EpubAnchor {
  page: number;
  top: number;
  label?: string;
  chapterPath?: string;
}
export interface ReaderBookmark extends ReaderLocation {
  previousRevision?: string;
}
export interface ReaderExtras {
  fingerprint: string;
  bookmarks: ReaderBookmark[];
  chapters: Record<string, number>;
  chapterAnchors: Record<string, EpubAnchor>;
  paged: boolean;
  rotation: number;
  continuous: boolean;
  spread: PdfSpread;
  fitPage: boolean;
  fitContent: boolean;
  lockedWidthRatio: number | null;
  lineHeight: number;
  margin: number;
  theme: "light" | "sepia" | "dark";
  themeBackgrounds: Partial<Record<ReaderExtras["theme"], string>>;
}
export const READER_EXTRAS_KEY = "nr:file-browser-reader-extras";
export const READER_EXTRAS_BUDGET = 256 * 1024;
export const READER_BOOKMARKS_KEY = "nr:file-browser-reader-bookmarks";
const MAX_READER_BOOKMARKS = 100;
const number = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
function records(store: BrowserSettingsStore): Record<string, ReaderExtras> {
  try {
    const raw = store.getItem(READER_EXTRAS_KEY);
    if (!raw || raw.length > READER_EXTRAS_BUDGET) return {};
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}

function normalizeBookmarks(
  items: ReaderBookmark[] | undefined,
): ReaderBookmark[] {
  return Array.isArray(items)
    ? items
        .slice(0, MAX_READER_BOOKMARKS)
        .filter(
          (item) =>
            item &&
            Number.isInteger(item.page) &&
            item.page > 0 &&
            item.page <= 100000 &&
            typeof item.top === "number" &&
            Number.isFinite(item.top),
        )
        .map((item) => ({
          page: item.page,
          ...readEpubAnchor(item),
          top: number(item.top, 0, -1e7, 1e7),
          label: typeof item.label === "string" ? item.label.slice(0, 120) : "",
          ...(typeof item.chapterPath === "string" &&
          item.chapterPath.length <= 2048
            ? { chapterPath: item.chapterPath }
            : {}),
          ...(typeof item.previousRevision === "string" &&
          item.previousRevision.length <= 256
            ? { previousRevision: item.previousRevision }
            : {}),
        }))
    : [];
}

type ReaderBookmarkRecords = Record<string, ReaderBookmark[]>;

function bookmarkRecords(
  store: BrowserSettingsStore,
  legacy: Record<string, ReaderExtras>,
): ReaderBookmarkRecords {
  const raw = store.getItem(READER_BOOKMARKS_KEY);
  if (raw === null)
    return Object.fromEntries(
      Object.entries(legacy).flatMap(([id, saved]) => {
        if (
          typeof saved?.fingerprint !== "string" ||
          !saved.fingerprint ||
          saved.fingerprint.length > 256
        )
          return [];
        const bookmarks = normalizeBookmarks(saved.bookmarks);
        return bookmarks.length
          ? [
              [
                id,
                bookmarks.map((item) => ({
                  ...item,
                  previousRevision: saved.fingerprint,
                })),
              ],
            ]
          : [];
      }),
    );
  if (raw.length > READER_EXTRAS_BUDGET) throw Error("书签记录超过存储预算");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("无法读取阅读书签");
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, items]) => {
      const normalized = normalizeBookmarks(items).filter(
        (item) => item.previousRevision,
      );
      return id.length <= 8192 && normalized.length ? [[id, normalized]] : [];
    }),
  );
}

function writeBookmarkRecords(
  store: BrowserSettingsStore,
  value: ReaderBookmarkRecords,
) {
  const json = JSON.stringify(value);
  if (json.length > READER_EXTRAS_BUDGET) throw Error("阅读书签超过存储预算");
  store.setItem(READER_BOOKMARKS_KEY, json);
}

export function saveReaderBookmarks(
  store: BrowserSettingsStore,
  id: string,
  fingerprint: string,
  items: ReaderBookmark[],
) {
  if (!fingerprint || fingerprint.length > 256)
    throw Error("无法核验当前文档版本");
  if (id.length > 8192 || items.length > MAX_READER_BOOKMARKS)
    throw Error("阅读书签已达存储上限");
  const previous = bookmarkRecords(store, records(store));
  const bookmarks = normalizeBookmarks(items).map((item) => ({
    ...item,
    previousRevision: item.previousRevision ?? fingerprint,
  }));
  if (bookmarks.length) {
    writeBookmarkRecords(store, { ...previous, [id]: bookmarks });
  } else {
    delete previous[id];
    writeBookmarkRecords(store, previous);
  }
}

export function readReaderExtras(
  store: BrowserSettingsStore,
  id: string,
  fingerprint: string,
  defaultContinuous = false,
): ReaderExtras {
  const entries = records(store);
  const saved = entries[id];
  const value = saved?.fingerprint === fingerprint ? saved : undefined;
  let bookmarks: ReaderBookmark[] = [];
  try {
    if (fingerprint)
      bookmarks = (bookmarkRecords(store, entries)[id] ?? []).map(
        ({ previousRevision, ...item }) =>
          previousRevision === fingerprint
            ? item
            : { ...item, previousRevision },
      );
  } catch {
    // Bookmarks and view preferences are independently recoverable.
  }
  return {
    fingerprint,
    bookmarks,
    chapters: Object.fromEntries(
      Object.entries(
        value?.chapters && typeof value.chapters === "object"
          ? value.chapters
          : {},
      )
        .slice(-1000)
        .filter(
          ([key, value]) =>
            /^\d+$/.test(key) &&
            typeof value === "number" &&
            Number.isFinite(value),
        )
        .map(([key, value]) => [key, number(value, 0, 0, 1e7)]),
    ),
    paged: value?.paged === true,
    chapterAnchors: Object.fromEntries(
      Object.entries(value?.chapterAnchors && typeof value.chapterAnchors === "object" ? value.chapterAnchors : {})
        .slice(-1000).filter(([key]) => /^\d{1,6}$/.test(key))
        .map(([key, anchor]) => [key, readEpubAnchor(anchor)]),
    ),
    rotation: [0, 90, 180, 270].includes(value?.rotation ?? -1)
      ? value!.rotation
      : 0,
    continuous:
      typeof value?.continuous === "boolean"
        ? value.continuous
        : defaultContinuous,
    spread: pdfSpread(value?.spread),
    fitPage: value?.fitPage === true,
    fitContent: value?.fitContent === true && value?.fitPage !== true && normalizePdfWidth(value?.lockedWidthRatio) === null,
    lockedWidthRatio: normalizePdfWidth(value?.lockedWidthRatio),
    lineHeight: number(value?.lineHeight, 1.75, 1.2, 2.4),
    margin: number(value?.margin, 5, 1, 12),
    theme:
      value?.theme === "dark" || value?.theme === "sepia"
        ? value.theme
        : "light",
    themeBackgrounds: Object.fromEntries(
      (["light", "sepia", "dark"] as const).flatMap((theme) => {
        const color = value?.themeBackgrounds?.[theme];
        return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
          ? [[theme, color]]
          : [];
      }),
    ),
  };
}
export function saveReaderExtras(
  store: BrowserSettingsStore,
  id: string,
  value: ReaderExtras,
) {
  const previous = records(store);
  if (store.getItem(READER_BOOKMARKS_KEY) === null)
    writeBookmarkRecords(store, bookmarkRecords(store, previous));
  const entries = Object.entries(previous)
    .filter(([key]) => key !== id)
    .slice(-31);
  const { bookmarks: _bookmarks, ...layout } = value;
  const json = JSON.stringify(Object.fromEntries([...entries, [id, layout]]));
  if (id.length > 8192 || json.length > READER_EXTRAS_BUDGET)
    throw Error("阅读设置超过存储预算");
  store.setItem(READER_EXTRAS_KEY, json);
}
