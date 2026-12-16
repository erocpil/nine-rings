import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  parseEpubArchiveAsync,
  resolveEpubPath,
  type ParsedEpub,
  type EpubTocItem,
} from "../lib/epub-library";
import {
  createIsolatedChapterResources,
  safeChapterDocument,
  EPUB_THEME_DEFAULT_BACKGROUNDS,
  EPUB_UNSAFE_ELEMENTS,
} from "./EpubReader";
import { readerCitation } from "../lib/local-files/reader-citation";
import { browserSettings } from "../lib/local-files/browser-settings";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import {
  readEpubAnchor,
  type EpubAnchor,
  readReaderPreviewState,
  saveReaderPreviewState,
} from "../lib/local-files/reader-preview-state";
import { useReaderPreviewNavigation } from "./ReaderPreviewNavigation";
import {
  createBrowserPreviewMatcher,
  type PreviewSearchOptions,
} from "../lib/local-files/browser-preview";
import { ToolbarIcon } from "./ToolbarIcon";
import { fingerprintReadingFile } from "../lib/reading-backup-format";
import {
  FileBrowserReaderOutline,
  type PreviewOutlineEntry,
} from "./FileBrowserReaderOutline";
import {
  FileBrowserReaderChrome,
  FileBrowserReaderSizeControls,
  type PreviewReaderHeader,
  usePreviewReaderPanels,
} from "./FileBrowserReaderChrome";
import { FileBrowserReaderSearch } from "./FileBrowserReaderSearch";
import { useEpubSpeech } from "../hooks/useEpubSpeech";
import { EpubPresetControls } from "./EpubPresetControls";
import { EPUB_FONT_SIZES, EPUB_LINE_HEIGHTS, EPUB_MARGINS } from "../lib/local-files/epub-presets";
import { EpubSpeechSettings, EpubSpeechControls } from "./EpubSpeechControls";
import { useIsolatedEpubFrame } from "../hooks/useIsolatedEpubFrame";
import type { EpubFrameEvent, EpubFramePosition, EpubPagination } from "../lib/epub-frame-protocol";

export function FileBrowserPreviewEpub({
  blob,
  header,
  identity,
  settings = browserSettings(),
  fallback,
  onEscape,
  showTools,
  dockSettings,
  focusMode,
  toolsHidden = false,
}: {
  blob: Blob;
  header: PreviewReaderHeader;
  identity: string;
  settings?: BrowserSettingsStore;
  fallback?: ReactNode;
  onEscape?: () => void;
  showTools?: () => void;
  dockSettings?: BrowserSettingsStore;
  focusMode?: boolean;
  toolsHidden?: boolean;
}) {
  const [frameReady, setFrameReady] = useState(false);
  const [book, setBook] = useState<ParsedEpub | null>(null),
    [chapter, setChapter] = useState(0),
    [font, setFont] = useState(100);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(true),
    [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null),
    fingerprint = useRef("");
  const [pagination, setPagination] = useState<EpubPagination>();
  const anchor = useRef<EpubAnchor>({});
  const top = useRef(0),
    scrollTimer = useRef<ReturnType<typeof setTimeout>>(),
    restored = useRef(false);
  const live = useRef({ chapter, font, settings, identity, book });
  live.current = { chapter, font, settings, identity, book };
  const reading = useReaderPreviewNavigation(
    settings,
    identity,
    fingerprint.current,
    () => ({
      page: live.current.chapter + 1,
      top: top.current,
      ...anchor.current,
      label: [live.current.book?.chapters[live.current.chapter]?.title,
        anchor.current.column && `第${anchor.current.column}页`].filter(Boolean).join(" · "),
      chapterPath: live.current.book?.chapters[live.current.chapter]?.path,
    }),
    (point) => go(point.page - 1, undefined, point.top, false, readEpubAnchor(point)),
    false,
    bookmark => {
      if (!bookmark.chapterPath) return;
      const chapters = live.current.book?.chapters ?? [];
      const index = chapters.findIndex(item => item.path === bookmark.chapterPath);
      if (index >= 0 && chapters.findIndex((item, position) => position > index && item.path === bookmark.chapterPath) < 0)
        return { page: index + 1, top: 0 };
    },
  );
  const [query, setQuery] = useState(""),
    [results, setResults] = useState<
      Array<{ chapter: number; occurrence: number; snippet: string }>
    >([]),
    [searching, setSearching] = useState(false),
    [scanned, setScanned] = useState(0);
  const [searchOptions, setSearchOptions] = useState<PreviewSearchOptions>({});
  const panels = usePreviewReaderPanels();
  const controls = useRef({ onEscape, showTools, toolsHidden });
  controls.current = { onEscape, showTools, toolsHidden };
  const searchInput = useRef<HTMLInputElement>(null);
  const chapterInput = useRef<HTMLInputElement>(null);
  const [activeHit, setActiveHit] = useState(-1);
  const stepSearch = useRef<(direction: number) => void>(() => {});
  const searchEpoch = useRef(0),
    selectedSearch = useRef<{
      query: string;
      occurrence: number;
      options: PreviewSearchOptions;
    } | null>(null);
  const [footnote, setFootnote] = useState<{
    text: string;
    chapter: number;
    fragment: string;
  } | null>(null);
  const footnoteRef = useRef(footnote);
  footnoteRef.current = footnote;
  const clearSearchResults = () => {
    speech.stop();
    searchEpoch.current++;
    setSearching(false);
    setActiveHit(-1);
    setResults([]);
    selectedSearch.current = null;
    bridge.send({ type: "search", search: { query: "", occurrence: 0 } });
  };
  const find = async () => {
    const epoch = ++searchEpoch.current,
      needle = query.trim();
    setResults([]);
    setActiveHit(-1);
    setScanned(0);
    if (!book || !needle) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const matchesIn = createBrowserPreviewMatcher(needle, searchOptions);
    const found: typeof results = [];
    for (let index = 0; index < book.chapters.length; index++) {
      if (searchEpoch.current !== epoch) return;
      const doc = new DOMParser().parseFromString(
        new TextDecoder().decode(book.files[book.chapters[index].path]),
        "text/html",
      );
      doc
        .querySelectorAll(`${EPUB_UNSAFE_ELEMENTS},style`)
        .forEach((node) => node.remove());
      const text = doc.body.textContent ?? "";
      const before = found.length;
      let occurrence = 0;
      for (const match of matchesIn(text, 1000 - found.length).matches) {
        found.push({
          chapter: index,
          occurrence: occurrence++,
          snippet: text.slice(Math.max(0, match.from - 30), match.to + 60),
        });
      }
      if (before !== found.length) setResults([...found]);
      setScanned(index + 1);
      if (found.length >= 1000) break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (searchEpoch.current === epoch) setSearching(false);
  };
  const persist = () => {
    if (!fingerprint.current || !live.current.book) return;
    const value = live.current;
    try {
      saveReaderPreviewState(value.settings, value.identity, {
        fingerprint: fingerprint.current,
        page: value.chapter + 1,
        zoom: 0,
        top: top.current,
        ...anchor.current,
        left: 0,
        font: value.font,
      });
      const chapterAnchors = { ...reading.extras.chapterAnchors };
      if (anchor.current.column !== undefined || anchor.current.textOffset !== undefined)
        chapterAnchors[String(value.chapter)] = anchor.current;
      else delete chapterAnchors[String(value.chapter)];
      reading.update({
        chapterAnchors,
        chapters: {
          ...reading.extras.chapters,
          [String(value.chapter)]: top.current,
        },
      });
    } catch {
      setNotice("无法保存阅读位置，本次阅读仍可继续。");
    }
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  useEffect(() => {
    const abort = new AbortController(),
      searches = searchEpoch;
    controller.current = abort;
    void (async () => {
      const bytes = await blob.arrayBuffer();
      abort.signal.throwIfAborted();
      fingerprint.current =
        blob.size > 32 * 1024 * 1024
          ? await fingerprintReadingFile(blob, abort.signal)
          : Array.from(
              new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
              (n) => n.toString(16).padStart(2, "0"),
            ).join("");
      abort.signal.throwIfAborted();
      const parsed = await parseEpubArchiveAsync(bytes, abort.signal);
      abort.signal.throwIfAborted();
      const state = readReaderPreviewState(
        live.current.settings,
        identity,
        fingerprint.current,
      );
      top.current = state.top;
      anchor.current = readEpubAnchor(state);
      setFont(state.font);
      setChapter(Math.min(state.page - 1, parsed.chapters.length - 1));
      setBook(parsed);
      setBusy(false);
    })().catch((cause) => {
      if (!abort.signal.aborted) {
        setError(String(cause));
        setBusy(false);
      }
    });
    return () => {
      clearTimeout(scrollTimer.current);
      searches.current++;
      persistRef.current();
      abort.abort();
    };
  }, [blob, identity]);
  const paged = reading.extras.paged;
  const customBackground = reading.extras.themeBackgrounds[reading.extras.theme];
  const chapterContent = useMemo(() => {
    if (!book) return null;
    const { resourceUrl, resources } = createIsolatedChapterResources(book);
    const source = safeChapterDocument(
      book, book.chapters[chapter].path, resourceUrl, font, 100,
      reading.extras.theme, customBackground,
      false, [],
    );
    // One viewport per column. The gap includes the two adjoining page margins.
    const columns = paged ? `
      html{height:100%!important;overflow:hidden!important}
      body{margin:0!important;width:100vw!important;max-width:none!important;height:100vh!important;min-height:0!important;max-height:100vh!important;box-sizing:border-box!important;padding-block:16px!important;overflow:hidden!important;column-count:1!important;column-width:${100 - 2 * reading.extras.margin}vw!important;column-fill:auto!important;column-gap:${2 * reading.extras.margin}vw!important}
      img,svg,video{max-height:calc(100vh - 32px)!important;object-fit:contain}
    ` : "";
    const layout = `<style>${columns}
    ::highlight(epub-spoken){background-color:#f5d377;color:#232025}
    [data-epub-spoken]{background-color:#f5d377!important;color:#232025!important}
    body{line-height:${reading.extras.lineHeight}!important;padding-left:${reading.extras.margin}vw!important;padding-right:${reading.extras.margin}vw!important}</style>`;
    return { html: source.replace("</head>", `${layout}</head>`), resources };
  }, [
    book, chapter, font, reading.extras.theme, reading.extras.lineHeight,
    reading.extras.margin, customBackground, paged,
  ]);
  const fragmentRef = useRef("");
  const pendingSeek = useRef(false);
  const takePosition = useCallback((): EpubFramePosition => {
    const position = { top: top.current, ...anchor.current, fragment: fragmentRef.current || undefined, search: selectedSearch.current ?? undefined };
    fragmentRef.current = "";
    selectedSearch.current = null;
    pendingSeek.current = false;
    return position;
  }, []);
  const go = (
    index: number,
    fragment?: string,
    destinationTop?: number,
    track = true,
    destinationAnchor?: EpubAnchor,
  ) => {
    if (!book || index < 0 || index >= book.chapters.length) return;
    speech.stop();
    clearTimeout(scrollTimer.current);
    if (track) reading.record();
    persist();
    top.current =
      destinationTop ??
      (fragment ? 0 : (reading.extras.chapters[String(index)] ?? 0));
    anchor.current = destinationAnchor ??
      (fragment || selectedSearch.current ? {} : (reading.extras.chapterAnchors[String(index)] ?? {}));
    fragmentRef.current = fragment ?? "";
    if (index !== chapter) {
      bridge.beginChapterChange();
      restored.current = false;
      setChapter(index);
    } else if (restored.current) bridge.send({ type: "seek", position: takePosition() });
    else pendingSeek.current = true;
  };
  const selectHit = (index: number) => {
    const item = results[index];
    if (!item) return;
    setActiveHit(index);
    selectedSearch.current = {
      query: query.trim(),
      occurrence: item.occurrence,
      options: searchOptions,
    };
    go(item.chapter);
  };
  stepSearch.current = (direction) => {
    if (results.length)
      selectHit(
        activeHit < 0
          ? direction > 0
            ? 0
            : results.length - 1
          : (activeHit + direction + results.length) % results.length,
      );
  };
  const turnPage = (direction: -1 | 1) => {
    if (!paged || !pagination || !restored.current) return;
    speech.stop();
    const column = pagination.page + direction;
    if (column > 0 && column <= pagination.count) {
      bridge.send({ type: "seek", position: { column } });
    } else {
      go(chapter + direction, undefined, 0, true, { column: direction > 0 ? 1 : 1e6 });
    }
  };
  const receiveFrameEvent = (event: EpubFrameEvent): void => {
    if (event.type === "sentence") {
      speech.receive(event);
      return;
    }
    if ((event.type === "ready" && !pendingSeek.current) ||
      (event.type === "scroll" && restored.current)) {
      setPagination(event.pagination);
      anchor.current = { column: event.pagination?.page, textOffset: event.textOffset };
    }
    if (event.type === "ready") {
      restored.current = true;
      setFrameReady(true);
      if (pendingSeek.current) bridge.send({ type: "seek", position: takePosition() });
      else top.current = event.top;
      return;
    }
    if (event.type === "scroll") {
      if (!restored.current) return;
      top.current = event.top;
      clearTimeout(scrollTimer.current);
      scrollTimer.current = setTimeout(() => persistRef.current(), 250);
      return;
    }
    if (event.type === "link") {
      if (!book || /^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(event.href.trim())) return;
      const target = resolveEpubPath(book.chapters[chapter].path, event.href);
      const index = book.chapters.findIndex(item => item.path === target.path);
      if (target.fragment) {
        const source = book.files[target.path];
        const note = source
          ? new DOMParser().parseFromString(new TextDecoder().decode(source), "text/html").getElementById(target.fragment)
          : null;
        if (note && (event.note || /footnote|endnote/.test(note.getAttribute("epub:type") ?? note.getAttribute("role") ?? ""))) {
          setFootnote({ text: note.textContent ?? "", chapter: index, fragment: target.fragment });
          return;
        }
      }
      if (index >= 0) go(index, target.fragment);
      return;
    }
    if (event.type === "gesture" && paged) {
      if (event.action === "swipe-left") turnPage(1);
      else if (event.action === "swipe-right") turnPage(-1);
      else controls.current.showTools?.();
    }
    if (event.type !== "key") return;
    switch (event.action) {
      case "find":
        controls.current.showTools?.();
        panels.change("search");
        requestAnimationFrame(() => searchInput.current?.focus());
        break;
      case "chapter":
        controls.current.showTools?.();
        requestAnimationFrame(() => chapterInput.current?.select());
        break;
      case "previous-match": stepSearch.current(-1); break;
      case "next-match": stepSearch.current(1); break;
      case "previous-page": turnPage(-1); break;
      case "next-page": turnPage(1); break;
      case "previous": go(chapter - 1); break;
      case "next": go(chapter + 1); break;
      case "escape":
        if (footnoteRef.current) setFootnote(null);
        else if (panels.live.current && !controls.current.toolsHidden) panels.change(null);
        else controls.current.onEscape?.();
        break;
    }
  };
  const bridge = useIsolatedEpubFrame(Boolean(book), receiveFrameEvent);
  const { connected, send } = bridge;
  const speech = useEpubSpeech(connected ? chapterContent : null, send, book?.language);
  const previousRender = useRef<{ book: ParsedEpub | null; chapter: number; paged: boolean }>();
  useLayoutEffect(() => {
    if (!chapterContent || !connected) return;
    clearTimeout(scrollTimer.current);
    setFrameReady(false);
    restored.current = false;
    const previous = previousRender.current;
    const preserveTextAnchor = previous?.book === book && previous?.chapter === chapter &&
      (previous.paged || paged || top.current > 0) && !pendingSeek.current;
    previousRender.current = { book, chapter, paged };
    send({ type: "render", chapter: chapterContent, paged, preserveTextAnchor,
      position: takePosition(), reflow: Boolean(dockSettings) || paged });
  }, [connected, chapterContent, dockSettings, send, takePosition, book, chapter, paged]);
  const goRef = useRef(go);
  goRef.current = go;
  const [selectedOutlineIndex, setSelectedOutlineIndex] = useState(-1);
  const outlineEntries = useMemo(() => {
    const entries: Array<PreviewOutlineEntry & { chapter?: number }> = [];
    if (book) {
      const chapters = new Map(
        book.chapters.map((item, index) => [item.path, index]),
      );
      const visit = (items: EpubTocItem[], depth: number) => {
        if (depth > 12) return;
        for (const item of items) {
          if (entries.length >= 1000) return;
          const target = chapters.get(item.path);
          const index = entries.length;
          entries.push({
            label: item.label,
            depth,
            chapter: target,
            navigate:
              target === undefined
                ? undefined
                : () => {
                    setSelectedOutlineIndex(index);
                    goRef.current(target, item.fragment);
                  },
          });
          visit(item.children, depth + 1);
        }
      };
      visit(book.toc, 0);
      if (!entries.length)
        book.chapters.slice(0, 1000).forEach((item, index) =>
          entries.push({
            label: item.title,
            depth: 0,
            chapter: index,
            navigate: () => goRef.current(index),
          }),
        );
    }
    return entries;
  }, [book]);
  const fontSizes = EPUB_FONT_SIZES;
  const smallerFont = [...fontSizes].reverse().find((size) => size < font);
  const largerFont = fontSizes.find((size) => size > font);
  const changeFont = (value: number) => {
    persist();
    restored.current = false;
    setFont(value);
  };
  return (
    <div
      className="file-browser-epub-preview"
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return;
        if (paged && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
          (event.key === "PageDown" || event.key === "PageUp") &&
          !(event.target as Element).closest("input,textarea,select,[contenteditable=true],.file-browser-reader-panel")) {
          event.preventDefault();
          event.stopPropagation();
          turnPage(event.key === "PageDown" ? 1 : -1);
          return;
        }
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "f"
        ) {
          event.preventDefault();
          event.stopPropagation();
          showTools?.();
          panels.change("search");
          requestAnimationFrame(() => searchInput.current?.focus());
          return;
        }
        if (
          event.key === "F3" ||
          ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g")
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "F3") stepSearch.current(event.shiftKey ? -1 : 1);
          else {
            showTools?.();
            requestAnimationFrame(() => chapterInput.current?.select());
          }
          return;
        }
        if (event.key === "Escape" && footnote) {
          event.preventDefault();
          event.stopPropagation();
          setFootnote(null);
        }
      }}
    >
      <FileBrowserReaderChrome
        format="EPUB"
        header={header}
        citation={book && frameReady ? readerCitation(header.filename, {
          format: "EPUB", chapter: chapter + 1, title: book.chapters[chapter].title, page: pagination?.page,
        }) : undefined}
        hidden={toolsHidden}
        dockSettings={dockSettings}
        focusMode={focusMode}
        panel={panels.panel}
        onPanel={panels.change}
        history={reading.historyControls}
        bookmarks={reading.bookmarkControls}
        navigation={
          <div className="file-browser-preview-zoom">
            <button
              type="button"
              className="btn-icon"
              aria-label="EPUB 上一章"
              disabled={!book || chapter === 0}
              onClick={() => go(chapter - 1)}
            >
              <ToolbarIcon name="chevronLeft" />
            </button>
            <label title={book?.chapters[chapter].title}>
              章{" "}
              <input
                ref={chapterInput}
                type="number"
                aria-label="EPUB 章号"
                value={chapter + 1}
                disabled={!book}
                min={1}
                max={book?.chapters.length ?? 1}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isInteger(value) && value > 0) go(value - 1);
                }}
              />
            </label>
            <span> / {book?.chapters.length ?? "…"}</span>
            <button
              type="button"
              className="btn-icon"
              aria-label="EPUB 下一章"
              disabled={!book || chapter === book.chapters.length - 1}
              onClick={() => go(chapter + 1)}
            >
              <ToolbarIcon name="chevronRight" />
            </button>
          </div>
        }
        sizing={
          <FileBrowserReaderSizeControls
            label="EPUB 字号"
            value={font}
            onChange={(value) => changeFont(Number(value))}
            disabled={!book}
            decrementLabel="减小 EPUB 字号"
            incrementLabel="增大 EPUB 字号"
            decrease={
              smallerFont === undefined
                ? undefined
                : () => changeFont(smallerFont)
            }
            increase={
              largerFont === undefined
                ? undefined
                : () => changeFont(largerFont)
            }
          >
            {fontSizes.map((size) => (
              <option key={size} value={size}>
                {size}%
              </option>
            ))}
          </FileBrowserReaderSizeControls>
        }
        settings={
          <div className="reader-epub-preferences">
            <label>
              阅读方式
              <select aria-label="EPUB 阅读方式" value={paged ? "paged" : "scroll"}
                onChange={(event) => {
                  persist();
                  restored.current = false;
                  reading.update({ paged: event.target.value === "paged" });
                }}>
                <option value="scroll">滚动</option>
                <option value="paged">分页</option>
              </select>
            </label>
            <label>
              行距
              <select
                aria-label="EPUB 行距"
                value={reading.extras.lineHeight}
                onChange={(event) => {
                  persist();
                  restored.current = false;
                  reading.update({ lineHeight: Number(event.target.value) });
                }}
              >
                {EPUB_LINE_HEIGHTS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label>
              页边距
              <select
                aria-label="EPUB 页边距"
                value={reading.extras.margin}
                onChange={(event) => {
                  persist();
                  restored.current = false;
                  reading.update({ margin: Number(event.target.value) });
                }}
              >
                {EPUB_MARGINS.map((value) => (
                  <option key={value} value={value}>
                    {value}%
                  </option>
                ))}
              </select>
            </label>
            <label>
              配色
              <select
                aria-label="EPUB 配色"
                value={reading.extras.theme}
                onChange={(event) => {
                  persist();
                  restored.current = false;
                  reading.update({
                    theme: event.target.value as "light" | "sepia" | "dark",
                  });
                }}
              >
                <option value="light">浅色</option>
                <option value="sepia">纸色</option>
                <option value="dark">深色</option>
              </select>
            </label>
            <label className="reader-epub-background">
              背景色
              <input
                type="color"
                aria-label="自定义 EPUB 背景色"
                value={
                  customBackground ??
                  EPUB_THEME_DEFAULT_BACKGROUNDS[reading.extras.theme]
                }
                onChange={(event) => {
                  persist();
                  restored.current = false;
                  reading.update({
                    themeBackgrounds: {
                      ...reading.extras.themeBackgrounds,
                      [reading.extras.theme]: event.target.value,
                    },
                  });
                }}
              />
            </label>
            {customBackground && (
              <button
                type="button"
                onClick={() => {
                  persist();
                  restored.current = false;
                  const themeBackgrounds = {
                    ...reading.extras.themeBackgrounds,
                  };
                  delete themeBackgrounds[reading.extras.theme];
                  reading.update({ themeBackgrounds });
                }}
              >
                恢复默认背景
              </button>
            )}
            <EpubPresetControls settings={settings} current={{
              font, lineHeight: reading.extras.lineHeight, margin: reading.extras.margin,
              theme: reading.extras.theme, background: customBackground,
            }} apply={(preset) => {
              persist();
              const themeBackgrounds = { ...reading.extras.themeBackgrounds };
              if (preset.background) themeBackgrounds[preset.theme] = preset.background;
              else delete themeBackgrounds[preset.theme];
              setFont(preset.font);
              reading.update({
                lineHeight: preset.lineHeight, margin: preset.margin, theme: preset.theme, themeBackgrounds,
              });
            }} />
            <EpubSpeechSettings speech={speech} ready={frameReady} close={() => panels.change(null)} />
          </div>
        }
        outline={
          book
            ? (close) => (
                <FileBrowserReaderOutline
                  format="EPUB"
                  entries={outlineEntries}
                  currentIndex={
                    outlineEntries[selectedOutlineIndex]?.chapter === chapter
                      ? selectedOutlineIndex
                      : outlineEntries.findIndex(
                          (item) => item.chapter === chapter,
                        )
                  }
                  onNavigate={close}
                />
              )
            : undefined
        }
        search={
          <FileBrowserReaderSearch
            format="EPUB"
            input={searchInput}
            query={query}
            options={searchOptions}
            onQuery={(value) => {
              setQuery(value);
              clearSearchResults();
            }}
            onOptions={(value) => {
              setSearchOptions(value);
              clearSearchResults();
            }}
            ready={Boolean(book)}
            searching={searching}
            status={
              searching
                ? `${results.length} 处 · 已扫描 ${scanned}/${book?.chapters.length} 章`
                : `${results.length} 处${results.length >= 1000 ? " · 已达1000条上限" : ""}`
            }
            onFind={() => void find()}
            onStop={() => {
              searchEpoch.current++;
              setSearching(false);
            }}
            results={results.map(
              (item) =>
                `${book?.chapters[item.chapter].title} · ${item.snippet}`,
            )}
            activeHit={activeHit}
            onSelect={selectHit}
            onStep={stepSearch.current}
          />
        }
      >
        <EpubSpeechControls speech={speech} />
        {footnote && (
          <aside
            className="reader-footnote"
            role="dialog"
            aria-label="EPUB 脚注"
          >
            <header>
              <strong>脚注</strong>
              <button
                type="button"
                aria-label="关闭脚注"
                onClick={() => setFootnote(null)}
              >
                ×
              </button>
            </header>
            <p>{footnote.text}</p>
            {footnote.chapter >= 0 && (
              <button
                type="button"
                onClick={() => {
                  go(footnote.chapter, footnote.fragment);
                  setFootnote(null);
                }}
              >
                前往脚注
              </button>
            )}
          </aside>
        )}

        {book && (
          <div aria-label="阅读进度" className="reader-preview-progress">
            第{chapter + 1}/{book.chapters.length}章 ·{" "}
            {paged ? (
              <span className="reader-epub-page-controls">
                <button type="button" className="btn-icon" aria-label="EPUB 上一页" title="上一页 (Page Up)"
                  disabled={!frameReady || !pagination || (!chapter && pagination.page === 1)}
                  onClick={() => turnPage(-1)}><ToolbarIcon name="chevronLeft" /></button>
                <span aria-live="polite">第{pagination?.page ?? "…"}/{pagination?.count ?? "…"}页</span>
                <button type="button" className="btn-icon" aria-label="EPUB 下一页" title="下一页 (Page Down)"
                  disabled={!frameReady || !pagination || (chapter === book.chapters.length - 1 && pagination.page === pagination.count)}
                  onClick={() => turnPage(1)}><ToolbarIcon name="chevronRight" /></button>
              </span>
            ) : `${Math.round(((chapter + 1) / book.chapters.length) * 100)}%`}
          </div>
        )}
        {busy && (
          <p role="status">
            正在解析 EPUB…{" "}
            <button
              type="button"
              onClick={() => {
                controller.current?.abort();
                setBusy(false);
                setError("已中断加载，可重新打开文件。");
              }}
            >
              中断加载
            </button>
          </p>
        )}
        {error && (
          <>
            <p role="status">无法预览此 EPUB：{error}</p>
            {fallback}
          </>
        )}
        {notice && <p role="status">{notice}</p>}
        {book && (
          <iframe
            style={{ visibility: frameReady ? "visible" : "hidden" }}
            title="EPUB 内容"
            tabIndex={0}
            ref={bridge.iframe}
            key={bridge.src}
            sandbox="allow-scripts"
            src={bridge.src}
          />
        )}
      </FileBrowserReaderChrome>
    </div>
  );
}
