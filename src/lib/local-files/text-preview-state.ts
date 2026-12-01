import type { BrowserSettingsStore } from "./browser-workspace-contract";
import { markdownContentFingerprint } from "../external-markdown-source";
import {
  DEFAULT_EDITOR_FOLD_ICONS,
  type EditorFoldIconConfig,
} from "../editor-fold-icons";

export const TEXT_READER_STATE_KEY = "nr:file-browser-text-reading";
export const TEXT_READER_OPTIONS_KEY = "nr:file-browser-text-options";
export const TEXT_READER_BOOKMARKS_KEY = "nr:file-browser-text-bookmarks";
const TEXT_READER_STATE_BUDGET = 512 * 1024;
const MAX_TEXT_READER_BOOKMARKS = 100;
export interface TextReaderBookmark {
  id: string;
  position: number;
  label: string;
  preview: string;
  unresolved?: true;
}
export interface TextReaderPosition {
  offset: number;
  left: number;
  from: number;
  to: number;
  folds: Array<{ from: number; to: number }>;
  bookmarks: TextReaderBookmark[];
  sourceChanged?: true;
}
export interface TextReaderOptions extends EditorFoldIconConfig {
  fontSize: number;
  editor_show_line_numbers: boolean;
}
const integer = (value: unknown, limit: number): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= limit;
export function normalizeTextReaderPosition(
  value: unknown,
  length: number,
): TextReaderPosition {
  const item = (
    value && typeof value === "object" ? value : {}
  ) as Partial<TextReaderPosition>;
  const point = (value: unknown) => (integer(value, length) ? value : 0);
  return {
    offset: point(item.offset),
    left:
      typeof item.left === "number" && Number.isFinite(item.left)
        ? Math.max(0, Math.min(100000, item.left))
        : 0,
    from: point(item.from),
    to: point(item.to),
    folds: Array.isArray(item.folds)
      ? item.folds
          .slice(0, 128)
          .filter(
            (range) =>
              range &&
              integer(range.from, length) &&
              integer(range.to, length) &&
              range.from < range.to,
          )
          .map(({ from, to }) => ({ from, to }))
      : [],
    bookmarks: Array.isArray(item.bookmarks)
      ? item.bookmarks
          .slice(0, MAX_TEXT_READER_BOOKMARKS)
          .filter(
            (mark) =>
              mark &&
              typeof mark.id === "string" &&
              mark.id.length <= 128 &&
              integer(mark.position, length) &&
              typeof mark.label === "string" &&
              typeof mark.preview === "string",
          )
          .map((mark) => ({
            id: mark.id,
            position: mark.position,
            label: mark.label.slice(0, 120),
            preview: mark.preview.slice(0, 120),
          }))
      : [],
  };
}
function readRecords(
  store: BrowserSettingsStore,
): Array<{ identity: string; fingerprint: string; position: unknown }> {
  const raw = store.getItem(TEXT_READER_STATE_KEY);
  if (!raw || raw.length > TEXT_READER_STATE_BUDGET) return [];
  try {
    const items = JSON.parse(raw);
    return Array.isArray(items)
      ? items
          .slice(0, 16)
          .filter(
            (item) =>
              item &&
              typeof item.identity === "string" &&
              item.identity.length <= 8192 &&
              typeof item.fingerprint === "string" &&
              item.fingerprint.length <= 128,
          )
      : [];
  } catch {
    return [];
  }
}

interface StoredBookmark extends TextReaderBookmark {
  fingerprint: string;
}
interface BookmarkRecord {
  identity: string;
  bookmarks: StoredBookmark[];
}

function bookmarkRecords(store: BrowserSettingsStore): BookmarkRecord[] {
  const raw = store.getItem(TEXT_READER_BOOKMARKS_KEY);
  if (raw === null) {
    return readRecords(store).flatMap(({ identity, fingerprint, position }) => {
      const { bookmarks } = normalizeTextReaderPosition(
        position,
        Number.MAX_SAFE_INTEGER,
      );
      return bookmarks.length
        ? [
            {
              identity,
              bookmarks: bookmarks.map((mark) => ({ ...mark, fingerprint })),
            },
          ]
        : [];
    });
  }
  if (raw.length > TEXT_READER_STATE_BUDGET)
    throw new Error("书签记录超出存储预算");
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error("无法读取书签记录");
  return value.flatMap((record) => {
    if (
      typeof record?.identity !== "string" ||
      record.identity.length > 8192 ||
      !Array.isArray(record.bookmarks)
    )
      return [];
    const bookmarks = record.bookmarks
      .slice(0, MAX_TEXT_READER_BOOKMARKS)
      .flatMap((item: StoredBookmark | null) => {
        if (
          typeof item?.fingerprint !== "string" ||
          item.fingerprint.length > 128
        )
          return [];
        const [bookmark] = normalizeTextReaderPosition(
          { bookmarks: [item] },
          Number.MAX_SAFE_INTEGER,
        ).bookmarks;
        return bookmark ? [{ ...bookmark, fingerprint: item.fingerprint }] : [];
      });
    return bookmarks.length
      ? [{ identity: record.identity as string, bookmarks }]
      : [];
  });
}

function writeBookmarkRecords(
  store: BrowserSettingsStore,
  records: BookmarkRecord[],
) {
  const json = JSON.stringify(records);
  if (json.length > TEXT_READER_STATE_BUDGET)
    throw new Error("书签已达存储预算");
  store.setItem(TEXT_READER_BOOKMARKS_KEY, json);
}

export function saveTextReaderBookmarks(
  store: BrowserSettingsStore,
  identity: string,
  source: string,
  bookmarks: TextReaderBookmark[],
) {
  if (identity.length > 8192 || bookmarks.length > MAX_TEXT_READER_BOOKMARKS)
    throw new Error("书签已达存储上限");
  const records = bookmarkRecords(store);
  const previous = records.find(
    (record) => record.identity === identity,
  )?.bookmarks;
  const fingerprint = markdownContentFingerprint(source);
  const next = bookmarks.flatMap((mark) => {
    const stored =
      mark.unresolved && previous?.find((item) => item.id === mark.id);
    if (mark.unresolved)
      return stored ? [{ ...stored, label: mark.label.slice(0, 120) }] : [];
    const [bookmark] = normalizeTextReaderPosition(
      { bookmarks: [mark] },
      source.length,
    ).bookmarks;
    return bookmark ? [{ ...bookmark, fingerprint }] : [];
  });
  const other = records.filter((record) => record.identity !== identity);
  writeBookmarkRecords(
    store,
    next.length ? [...other, { identity, bookmarks: next }] : other,
  );
}

export function readTextReaderPosition(
  store: BrowserSettingsStore,
  identity: string,
  source: string,
) {
  let position = normalizeTextReaderPosition(null, source.length);
  const fingerprint = markdownContentFingerprint(source);
  try {
    const item = readRecords(store).find((item) => item.identity === identity);
    if (item?.fingerprint === fingerprint)
      position = normalizeTextReaderPosition(item.position, source.length);
    else if (item) {
      const previous = normalizeTextReaderPosition(
        item.position,
        Number.MAX_SAFE_INTEGER,
      );
      position = {
        ...position,
        offset: Math.min(previous.offset, source.length),
        left: previous.left,
        sourceChanged: true,
      };
    }
  } catch {
    // Positions and bookmarks remain independently recoverable.
  }
  try {
    const bookmarks =
      bookmarkRecords(store).find((record) => record.identity === identity)
        ?.bookmarks ?? [];
    position.bookmarks = bookmarks.map(({ fingerprint: saved, ...mark }) => {
      if (saved === fingerprint && mark.position <= source.length) return mark;
      const offset =
        mark.preview.trim().length >= 3 ? source.indexOf(mark.preview) : -1;
      if (offset >= 0 && source.indexOf(mark.preview, offset + 1) < 0)
        return { ...mark, position: offset };
      return {
        ...mark,
        position: Math.min(mark.position, source.length),
        unresolved: true,
      };
    });
  } catch {
    // A damaged bookmark record must not prevent opening the preview.
  }
  return position;
}
export function saveTextReaderPosition(
  store: BrowserSettingsStore,
  identity: string,
  source: string,
  position: TextReaderPosition,
) {
  // Move explicit bookmarks out before the LRU can evict legacy records.
  if (store.getItem(TEXT_READER_BOOKMARKS_KEY) === null)
    writeBookmarkRecords(store, bookmarkRecords(store));
  const { bookmarks: _bookmarks, ...view } = normalizeTextReaderPosition(
    position,
    source.length,
  );
  const record = {
    identity,
    fingerprint: markdownContentFingerprint(source),
    position: view,
  };
  const items = [
    record,
    ...readRecords(store).filter((item) => item.identity !== identity),
  ].slice(0, 16);
  const json = JSON.stringify(items);
  if (identity.length > 8192 || json.length > TEXT_READER_STATE_BUDGET)
    throw new Error("阅读状态已达存储预算");
  store.setItem(TEXT_READER_STATE_KEY, json);
}
export function readTextReaderOptions(
  store: BrowserSettingsStore,
): TextReaderOptions {
  let value: Partial<TextReaderOptions> = {};
  try {
    value = JSON.parse(store.getItem(TEXT_READER_OPTIONS_KEY) ?? "{}") ?? {};
  } catch {
    /* Defaults keep browsing available. */
  }
  const symbol = (value: unknown, fallback: string) =>
    typeof value === "string" && value.trim() && [...value].length <= 8
      ? value
      : fallback;
  return {
    ...DEFAULT_EDITOR_FOLD_ICONS,
    fontSize:
      typeof value.fontSize === "number" && Number.isFinite(value.fontSize)
        ? Math.max(12, Math.min(32, Math.round(value.fontSize)))
        : 16,
    editor_show_line_numbers: value.editor_show_line_numbers !== false,
    editor_fold_icon_style: ["chevron", "triangle", "custom"].includes(
      value.editor_fold_icon_style ?? "",
    )
      ? value.editor_fold_icon_style!
      : "chevron",
    editor_fold_icon_collapsed: symbol(
      value.editor_fold_icon_collapsed,
      DEFAULT_EDITOR_FOLD_ICONS.editor_fold_icon_collapsed,
    ),
    editor_fold_icon_expanded: symbol(
      value.editor_fold_icon_expanded,
      DEFAULT_EDITOR_FOLD_ICONS.editor_fold_icon_expanded,
    ),
  };
}
