import {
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
  createResourceRegistry,
  safeChapterDocument,
  markFrameSearch,
  EPUB_THEME_DEFAULT_BACKGROUNDS,
  EPUB_UNSAFE_ELEMENTS,
} from "./EpubReader";
import { browserSettings } from "../lib/local-files/browser-settings";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import {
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

/** Device-local archive projection: no import, library identity or writable book. */
function revealEpubFragment(doc: Document, fragment: string) {
  let decoded = fragment;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    // A literal percent sign may be part of an EPUB anchor.
  }
  const target =
    doc.getElementById(decoded) ??
    doc.getElementById(fragment) ??
    Array.from(doc.getElementsByName(decoded)).find(
      (element) => element.localName === "a",
    );
  target?.scrollIntoView({ block: "start", inline: "nearest" });
}

function captureEpubReflowAnchor(doc: Document, win: Window) {
  for (const bias of [0.35, 0.5, 0.65]) {
    const x = win.innerWidth * bias;
    const y = 18;
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range?.startContainer.nodeType === 3) {
      const top = range.getBoundingClientRect().top;
      return { target: range, top };
    }
    const element = doc
      .elementFromPoint(x, y)
      ?.closest("p, li, pre, h1, h2, h3, h4, h5, h6, figure, img");
    if (element)
      return { target: element, top: element.getBoundingClientRect().top };
  }
  return null;
}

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
  const frame = useRef<HTMLIFrameElement>(null),
    controller = useRef<AbortController | null>(null),
    fingerprint = useRef("");
  const top = useRef(0),
    binding = useRef<() => void>(() => {}),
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
      label: live.current.book?.chapters[live.current.chapter]?.title,
    }),
    (point) => go(point.page - 1, undefined, point.top, false),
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
    searchEpoch.current++;
    setSearching(false);
    setActiveHit(-1);
    setResults([]);
    selectedSearch.current = null;
    if (frame.current?.contentDocument)
      markFrameSearch(frame.current.contentDocument, "", 0);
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
        left: 0,
        font: value.font,
      });
      reading.update({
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
      binding.current();
      searches.current++;
      persistRef.current();
      abort.abort();
    };
  }, [blob, identity]);
  const resources = useMemo(
    () => (book ? createResourceRegistry(book) : null),
    [book],
  );
  useEffect(() => () => resources?.destroy(), [resources]);
  const customBackground =
    reading.extras.themeBackgrounds[reading.extras.theme];
  const html = useMemo(() => {
    if (!book || !resources) return "";
    // Reuse the reader sanitizer; sandbox excludes archive scripts and network access.
    const source = safeChapterDocument(
      book,
      book.chapters[chapter].path,
      resources.resourceUrl,
      font,
      100,
      reading.extras.theme,
      customBackground,
      false,
      [],
      false,
    );
    const layout = `<style>body{line-height:${reading.extras.lineHeight}!important;padding-left:${reading.extras.margin}vw!important;padding-right:${reading.extras.margin}vw!important}</style>`;
    return source
      .replace("</head>", `${layout}</head>`)
      .replace(
        /<head([^>]*)>/i,
        "<head$1><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data:; media-src blob:;\">",
      );
  }, [
    book,
    resources,
    chapter,
    font,
    reading.extras.theme,
    reading.extras.lineHeight,
    reading.extras.margin,
    customBackground,
  ]);
  useLayoutEffect(() => setFrameReady(false), [html]);
  const go = (
    index: number,
    fragment?: string,
    destinationTop?: number,
    track = true,
  ) => {
    if (!book || index < 0 || index >= book.chapters.length) return;
    const canScrollCurrent = index === chapter && restored.current;
    if (track) reading.record();
    persist();
    restored.current = false;
    top.current =
      destinationTop ??
      (fragment ? 0 : (reading.extras.chapters[String(index)] ?? 0));
    fragmentRef.current = fragment ?? "";
    if (canScrollCurrent) {
      const win = frame.current?.contentWindow;
      const doc = frame.current?.contentDocument;
      win?.scrollTo(0, top.current);
      if (fragment && doc) revealEpubFragment(doc, fragment);
      fragmentRef.current = "";
      restored.current = true;
      if (selectedSearch.current) {
        const selected = selectedSearch.current;
        markFrameSearch(
          frame.current!.contentDocument!,
          selected.query,
          selected.occurrence,
          selected.options,
        )?.scrollIntoView({ block: "center" });
        selectedSearch.current = null;
      }
      if (win) top.current = win.scrollY;
    } else if (index !== chapter) setChapter(index);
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
  const fragmentRef = useRef("");
  const loaded = () => {
    binding.current();
    const doc = frame.current?.contentDocument,
      win = frame.current?.contentWindow;
    if (!doc || !win) return;
    let timer: ReturnType<typeof setTimeout>,
      closed = false;
    let lastWidth = win.innerWidth;
    let anchor: ReturnType<typeof captureEpubReflowAnchor> = null;
    const trackReflow = Boolean(dockSettings);
    const capture = () => {
      if (trackReflow) anchor = captureEpubReflowAnchor(doc, win);
    };
    const restore = async () => {
      await doc.fonts.ready;
      await Promise.all(
        Array.from(doc.images).map((img) => img.decode?.().catch(() => {})),
      );
      if (
        closed ||
        live.current.chapter !== chapter ||
        frame.current?.contentDocument !== doc
      )
        return;
      win.scrollTo(0, top.current);
      if (fragmentRef.current) revealEpubFragment(doc, fragmentRef.current);
      fragmentRef.current = "";
      restored.current = true;
      if (selectedSearch.current) {
        const selected = selectedSearch.current;
        markFrameSearch(
          doc,
          selected.query,
          selected.occurrence,
          selected.options,
        )?.scrollIntoView({ block: "center" });
        selectedSearch.current = null;
      }
      top.current = win.scrollY;
      capture();
    };
    void restore();
    const scroll = () => {
      if (!restored.current) return;
      top.current = win.scrollY;
      if (lastWidth === win.innerWidth) capture();
      clearTimeout(timer);
      timer = setTimeout(() => persistRef.current(), 250);
    };
    const resize = () => {
      if (lastWidth === win.innerWidth || closed) return;
      lastWidth = win.innerWidth;
      if (!restored.current || live.current.chapter !== chapter) return;
      if (anchor)
        win.scrollBy(0, anchor.target.getBoundingClientRect().top - anchor.top);
      top.current = win.scrollY;
      capture();
      clearTimeout(timer);
      timer = setTimeout(() => persistRef.current(), 250);
    };
    const click = (event: MouseEvent) => {
      const link = (event.target as Element)?.closest?.("a[href]");
      if (!link || !book) return;
      event.preventDefault();
      const href = link.getAttribute("href")!;
      if (/^(?:[a-z]+:|\/\/)/i.test(href)) return;
      const target = resolveEpubPath(book.chapters[chapter].path, href);
      const index = book.chapters.findIndex(
        (item) => item.path === target.path,
      );
      if (target.fragment) {
        const source = book.files[target.path];
        const noteDoc = source
          ? new DOMParser().parseFromString(
              new TextDecoder().decode(source),
              "text/html",
            )
          : null;
        const note = noteDoc?.getElementById(target.fragment);
        if (
          note &&
          (/noteref/.test(link.getAttribute("epub:type") ?? "") ||
            link.getAttribute("role") === "doc-noteref" ||
            /footnote|endnote/.test(
              note.getAttribute("epub:type") ?? note.getAttribute("role") ?? "",
            ))
        ) {
          setFootnote({
            text: note.textContent ?? "",
            chapter: index,
            fragment: target.fragment,
          });
          return;
        }
      }
      if (index >= 0) go(index, target.fragment);
    };
    const key = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        controls.current.showTools?.();
        panels.change("search");
        requestAnimationFrame(() => searchInput.current?.focus());
        return;
      }
      if (
        event.key === "F3" ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g")
      ) {
        event.preventDefault();
        if (event.key === "F3") stepSearch.current(event.shiftKey ? -1 : 1);
        else {
          controls.current.showTools?.();
          requestAnimationFrame(() => chapterInput.current?.select());
        }
        return;
      }
      if (event.key === "Escape" && footnoteRef.current) {
        event.preventDefault();
        setFootnote(null);
        return;
      }
      if (
        event.key === "Escape" &&
        panels.live.current &&
        !controls.current.toolsHidden
      ) {
        event.preventDefault();
        panels.change(null);
        return;
      }
      if (event.key === "Escape" && controls.current.onEscape) {
        event.preventDefault();
        controls.current.onEscape();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "ArrowRight") {
        event.preventDefault();
        go(chapter + 1);
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "ArrowLeft") {
        event.preventDefault();
        go(chapter - 1);
      }
    };
    win.addEventListener("scroll", scroll);
    if (trackReflow) win.addEventListener("resize", resize);
    doc.addEventListener("click", click);
    doc.addEventListener("keydown", key);
    setFrameReady(true);
    binding.current = () => {
      closed = true;
      clearTimeout(timer);
      win.removeEventListener("scroll", scroll);
      win.removeEventListener("resize", resize);
      doc.removeEventListener("click", click);
      doc.removeEventListener("keydown", key);
    };
  };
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
  const fontSizes = [75, 100, 125, 150, 175, 200];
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
                {[1.4, 1.6, 1.75, 2, 2.2].map((value) => (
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
                {[2, 5, 8, 12].map((value) => (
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
            {Math.round(((chapter + 1) / book.chapters.length) * 100)}%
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
            ref={frame}
            sandbox="allow-same-origin allow-scripts"
            srcDoc={html}
            onLoad={loaded}
          />
        )}
      </FileBrowserReaderChrome>
    </div>
  );
}
