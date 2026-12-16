import { useEffect, useRef, useState } from "react";
import {
  readReaderExtras,
  saveReaderBookmarks,
  saveReaderExtras,
  type ReaderBookmark,
  type ReaderExtras,
  type ReaderLocation,
} from "../lib/local-files/reader-extras";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import { ToolbarIcon } from "./ToolbarIcon";
function samePosition(a: ReaderLocation, b: ReaderLocation, purpose: "bookmark" | "history") {
  if (a.page !== b.page) return false;
  if (a.textOffset !== undefined && b.textOffset !== undefined)
    return a.textOffset === b.textOffset;
  if (a.column !== undefined || b.column !== undefined) return a.column === b.column;
  const distance = Math.abs(a.top - b.top);
  return purpose === "bookmark" ? distance < 20 : distance <= 2;
}
export function useReaderPreviewNavigation(
  settings: BrowserSettingsStore,
  identity: string,
  fingerprint: string,
  locate: () => ReaderLocation,
  navigate: (location: ReaderLocation) => void,
  defaultContinuous = false,
  relocateBookmark?: (bookmark: ReaderBookmark) => ReaderLocation | undefined,
) {
  const [storedExtras, setExtras] = useState(() => ({
    identity,
    value: readReaderExtras(settings, identity, fingerprint, defaultContinuous),
  }));
  const extras =
    storedExtras.identity === identity &&
    storedExtras.value.fingerprint === fingerprint
      ? storedExtras.value
      : readReaderExtras(settings, identity, fingerprint, defaultContinuous);
  const [notice, setNotice] = useState("");
  const [rename, setRename] = useState<{ index: number; label: string }>();
  const live = useRef({
    settings,
    identity,
    fingerprint,
    locate,
    navigate,
    extras,
  });
  live.current = { settings, identity, fingerprint, locate, navigate, extras };
  const history = useRef<{ back: ReaderLocation[]; forward: ReaderLocation[] }>(
    { back: [], forward: [] },
  );
  const [, refresh] = useState(0);
  useEffect(() => {
    setExtras({
      identity,
      value: readReaderExtras(
        live.current.settings,
        identity,
        fingerprint,
        defaultContinuous,
      ),
    });
    setRename(undefined);
    history.current = { back: [], forward: [] };
    refresh((value) => value + 1);
  }, [identity, fingerprint, defaultContinuous]);
  const update = (patch: Partial<ReaderExtras>) => {
    const value = live.current,
      next = {
        ...(value.extras.fingerprint === value.fingerprint
          ? value.extras
          : readReaderExtras(
              value.settings,
              value.identity,
              value.fingerprint,
              defaultContinuous,
            )),
        ...patch,
        fingerprint: value.fingerprint,
      };
    // Preserve back-to-back writes before React commits the next render.
    value.extras = next;
    try {
      if (value.fingerprint)
        saveReaderExtras(value.settings, value.identity, next);
      setExtras({ identity: value.identity, value: next });
    } catch {
      setNotice("无法保存阅读设置，本次阅读仍可继续。");
      setExtras({ identity: value.identity, value: next });
    }
  };
  const updateBookmarks = (bookmarks: ReaderBookmark[]) => {
    const value = live.current;
    try {
      saveReaderBookmarks(
        value.settings,
        value.identity,
        value.fingerprint,
        bookmarks,
      );
      const next = { ...value.extras, bookmarks };
      value.extras = next;
      setExtras({ identity: value.identity, value: next });
      setNotice("");
    } catch (cause) {
      setNotice(
        `无法保存阅读书签。${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  };
  const record = () => {
    const point = live.current.locate();
    const previous = history.current.back[history.current.back.length - 1];
    if (
      !previous ||
      !samePosition(previous, point, "history")
    )
      history.current.back.push(point);
    history.current.back = history.current.back.slice(-50);
    history.current.forward = [];
    refresh((value) => value + 1);
  };
  const jump = (point: ReaderLocation) => {
    record();
    live.current.navigate(point);
  };
  const move = (back: boolean) => {
    const value = history.current,
      from = back ? value.back : value.forward,
      to = back ? value.forward : value.back;
    const point = from.pop();
    if (!point) return;
    to.push(live.current.locate());
    live.current.navigate(point);
    refresh((value) => value + 1);
  };
  const historyControls = (
    <div className="reader-preview-navigation">
      <button
        type="button"
        className="btn-icon"
        aria-label="返回阅读位置"
        title="返回跳转前的位置"
        disabled={!history.current.back.length}
        onClick={() => move(true)}
      >
        <ToolbarIcon name="chevronLeft" />
      </button>
      <button
        type="button"
        className="btn-icon"
        aria-label="前进阅读位置"
        title="前进到下一阅读位置"
        disabled={!history.current.forward.length}
        onClick={() => move(false)}
      >
        <ToolbarIcon name="chevronRight" />
      </button>
    </div>
  );
  const bookmarkControls = (onNavigate: () => void) => (
    <div className="file-browser-reader-bookmarks">
      <button
        type="button"
        className="btn-icon"
        disabled={!fingerprint}
        aria-label="添加阅读书签"
        title="保存当前阅读位置"
        onClick={() => {
          const point = live.current.locate();
          if (
            !extras.bookmarks.some(
              (item) =>
                !item.previousRevision &&
                samePosition(item, point, "bookmark"),
            )
          )
            updateBookmarks([...extras.bookmarks, point]);
        }}
      >
        <ToolbarIcon name="bookmark" />
      </button>
      <div className="file-browser-reader-bookmark-list">
        {extras.bookmarks.length === 0 && <span>暂无书签</span>}
        {extras.bookmarks.map((item, index) => {
          const target = item.previousRevision
            ? relocateBookmark?.(item)
            : item;
          return rename?.index === index ? (
            <form
              key={index}
              onSubmit={(event) => {
                event.preventDefault();
                updateBookmarks(
                  extras.bookmarks.map((bookmark, position) =>
                    position === index
                      ? { ...bookmark, label: rename.label.trim() }
                      : bookmark,
                  ),
                );
                setRename(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setRename(undefined);
              }}
            >
              <input
                autoFocus
                aria-label="阅读书签名称"
                value={rename.label}
                maxLength={120}
                onChange={(event) =>
                  setRename({ index, label: event.target.value })
                }
              />
              <button type="submit">保存</button>
              <button type="button" onClick={() => setRename(undefined)}>
                取消
              </button>
            </form>
          ) : (
            <div key={index}>
              <button
                type="button"
                disabled={!target}
                onClick={() => {
                  if (target) {
                    jump(target);
                    onNavigate();
                  }
                }}
              >
                {item.label || `第 ${item.page} 页／章`}
                {item.previousRevision &&
                  (target ? "（已定位到章节）" : "（位置待确认）")}
              </button>
              <button
                type="button"
                className="btn-icon"
                aria-label={`重命名阅读书签 ${index + 1}`}
                onClick={() => setRename({ index, label: item.label ?? "" })}
              >
                <ToolbarIcon name="edit" />
              </button>
              <button
                type="button"
                aria-label={`删除阅读书签 ${index + 1}`}
                onClick={() => {
                  setRename(undefined);
                  updateBookmarks(
                    extras.bookmarks.filter((_, i) => i !== index),
                  );
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      {notice && <span role="status">{notice}</span>}
    </div>
  );
  return { extras, update, jump, record, historyControls, bookmarkControls };
}
