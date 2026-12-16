import type { EpubFrameCommand, EpubFrameDecorations, EpubFrameEvent, EpubFrameResource } from "../lib/epub-frame-protocol";
import { useIsolatedEpubFrame } from "../hooks/useIsolatedEpubFrame";
import { EditorFoldIcon } from "./EditorFoldIcon";
import { ReaderToolbar, type ReaderToolPanel } from "./ReaderToolbar";
import { normalizeEpubWidth } from "../lib/reader-width";
import { ToolbarIcon } from "./ToolbarIcon";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  addLocalEpubBookmark,
  addLocalEpubHighlight,
  deleteLocalEpubBookmark,
  deleteLocalEpubHighlight,
  loadLocalEpub,
  listLocalEpubBookmarks,
  listLocalEpubHighlights,
  resolveEpubPath,
  updateLocalEpubHighlight,
  updateLocalEpubProgress,
  type EpubTextAnchor,
  type EpubTocItem,
  type LocalEpubBookmark,
  type LocalEpubEntry,
  type LocalEpubHighlight,
  type LocalEpubLineMerge,
  type ParsedEpub,
} from "../lib/epub-library";

interface Props {
  embedded?: boolean;
  documentId: string;
  fullscreen?: boolean;
  onClose: () => void;
  initialHighlightId?: string | null;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onCreateExcerpt?: (excerpt: { epubId: string; epubName: string; chapter: number; chapterTitle: string; selectedText: string; highlightId: string; anchor: EpubTextAnchor }) => Promise<void>;
}

interface EpubSelection {
  anchor: EpubTextAnchor;
  text: string;
  lineMergeBoundary?: Pick<LocalEpubLineMerge, "left" | "right">;
}

interface EpubSearchMatch {
  chapter: number;
  offset: number;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  aac: "audio/aac",
  css: "text/css",
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  m4a: "audio/mp4",
  m4v: "video/mp4",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  ogv: "video/ogg",
  otf: "font/otf",
  png: "image/png",
  svg: "image/svg+xml",
  ttf: "font/ttf",
  wav: "audio/wav",
  webm: "video/webm",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
};

export const EPUB_THEME_DEFAULT_BACKGROUNDS = { light: "#fffdf9", sepia: "#f4ecd8", dark: "#202124" } as const;
export const EPUB_UNSAFE_ELEMENTS = "script, iframe, frame, object, embed, form, input, button, textarea, select, base, meta[http-equiv]";
const EPUB_BACKGROUND_PRESETS = ["#ffffff", "#fffdf9", "#f7f1df", "#eaf2e3", "#e8f0f7", "#202124", "#17191c"];

function isDarkColor(color: string): boolean {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return false;
  const value = Number.parseInt(match[1], 16);
  const red = value >> 16;
  const green = value >> 8 & 0xff;
  const blue = value & 0xff;
  return red * .299 + green * .587 + blue * .114 < 145;
}

function mimeForPath(path: string): string {
  return MIME_BY_EXTENSION[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

function chapterPlainText(book: ParsedEpub, chapter: number, smartLineMerge = false, manualLineMerges: LocalEpubLineMerge[] = []): string {
  const bytes = book.files[book.chapters[chapter].path];
  if (!bytes) return "";
  const source = new TextDecoder().decode(bytes);
  const document = new DOMParser().parseFromString(source, "text/html");
  document.querySelectorAll("script, style").forEach((node) => node.remove());
  applyManualLineMerges(document, manualLineMerges.filter((fix) => fix.chapterPath === book.chapters[chapter].path));
  if (smartLineMerge) normalizeHardLineBreaks(document);
  return document.body.textContent ?? "";
}

function isHardLineContinuation(previous: string, next: string): boolean {
  const left = previous.replace(/\s+/g, " ").trim();
  const right = next.replace(/\s+/g, " ").trim();
  if (!left || !right || left.length > 180 || right.length > 180) return false;
  if (/[.!?。！？:：;；]$/.test(left) || /^[—–•▪◦]/.test(right)) return false;
  return /^[a-zà-öø-ÿ]/.test(right);
}

function normalizeHardLineBreaks(document: Document): void {
  const excluded = "h1,h2,h3,h4,h5,h6,li,pre,code,table,figure,figcaption,blockquote,address,nav";
  document.querySelectorAll("br").forEach((breakNode) => {
    if (breakNode.parentElement?.closest(excluded)) return;
    const previous = breakNode.previousSibling?.textContent ?? "";
    const next = breakNode.nextSibling?.textContent ?? "";
    if (isHardLineContinuation(previous, next)) breakNode.replaceWith(document.createTextNode(" "));
  });
  const candidates = [...document.querySelectorAll<HTMLElement>("p, div")];
  for (const element of candidates) {
    if (!element.isConnected || element.closest(excluded) || element.querySelector("p, div, br, ul, ol, table, pre, blockquote")) continue;
    if (/poem|verse|stanza|title|heading|caption|credit|author/i.test(element.className)) continue;
    if (/text-align\s*:\s*(?:center|right)/i.test(element.getAttribute("style") ?? "")) continue;
    let next = element.nextElementSibling as HTMLElement | null;
    while (next && /^(p|div)$/.test(next.tagName.toLowerCase())
      && !next.closest(excluded)
      && !next.querySelector("p, div, br, ul, ol, table, pre, blockquote")
      && !/poem|verse|stanza|title|heading|caption|credit|author/i.test(next.className)
      && !/text-align\s*:\s*(?:center|right)/i.test(next.getAttribute("style") ?? "")
      && isHardLineContinuation(element.textContent ?? "", next.textContent ?? "")) {
      element.append(document.createTextNode(" "), ...Array.from(next.childNodes));
      const following = next.nextElementSibling as HTMLElement | null;
      next.remove();
      next = following;
    }
  }
  document.body?.normalize();
}

function normalizedText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function applyManualLineMerges(document: Document, fixes: LocalEpubLineMerge[]): void {
  for (const fix of fixes) {
    let applied = false;
    for (const breakNode of [...document.querySelectorAll("br")]) {
      const parentText = normalizedText(breakNode.parentElement?.textContent ?? "");
      if (!parentText.includes(fix.left) || !parentText.includes(fix.right)) continue;
      breakNode.replaceWith(document.createTextNode(" "));
      applied = true;
      break;
    }
    if (applied) continue;
    for (const leftElement of [...document.querySelectorAll<HTMLElement>("p, div")]) {
      if (!leftElement.isConnected || !normalizedText(leftElement.textContent ?? "").endsWith(fix.left)) continue;
      let rightElement = leftElement.nextElementSibling as HTMLElement | null;
      while (rightElement && !normalizedText(rightElement.textContent ?? "")) rightElement = rightElement.nextElementSibling as HTMLElement | null;
      if (!rightElement || !/^(p|div)$/i.test(rightElement.tagName) || !normalizedText(rightElement.textContent ?? "").startsWith(fix.right)) continue;
      leftElement.append(document.createTextNode(" "), ...Array.from(rightElement.childNodes));
      rightElement.remove();
      applied = true;
      break;
    }
  }
  document.body?.normalize();
}

function rewriteCssResources(css: string, basePath: string, resourceUrl: (path: string) => string | null): string {
  return css
    .replace(/@import\s+(?:url\()?[^;]+;?/gi, "")
    .replace(/url\(\s*(['"]?)([^)'"\s]+)\1\s*\)/gi, (match, _quote, href: string) => {
      if (/^(?:data:|blob:|#)/i.test(href)) return match;
      if (/^(?:https?:|\/\/)/i.test(href)) return "url(\"\")";
      const targetUrl = resourceUrl(resolveEpubPath(basePath, href).path);
      return targetUrl ? `url("${targetUrl}")` : "url(\"\")";
    });
}

/** Return references and structured-cloneable bytes. Object URLs are created
 * by the opaque frame, whose origin cannot read URLs made by the host. */
export function createIsolatedChapterResources(book: ParsedEpub) {
  const resources: EpubFrameResource[] = [];
  const identifiers = new Map<string, string>();
  const resourceUrl = (path: string): string | null => {
    const known = identifiers.get(path);
    if (known) return known;
    const bytes = book.files[path];
    if (!bytes) return null;
    const index = resources.length;
    const identifier = `nr-epub-resource:${index}`;
    identifiers.set(path, identifier);
    resources.push("");
    const mime = mimeForPath(path);
    resources[index] = mime === "text/css"
      ? rewriteCssResources(new TextDecoder().decode(bytes), path, resourceUrl)
      : new Blob([bytes], { type: mime });
    return identifier;
  };
  return { resources, resourceUrl };
}

export function safeChapterDocument(
  book: ParsedEpub,
  chapterPath: string,
  resourceUrl: (path: string) => string | null,
  fontSize: number,
  contentWidth: number,
  theme: LocalEpubEntry["theme"],
  customBackground?: string,
  smartLineMerge = false,
  manualLineMerges: LocalEpubLineMerge[] = [],
): string {
  const bytes = book.files[chapterPath];
  if (!bytes) throw new Error("EPUB 章节内容不存在");
  const source = new TextDecoder().decode(bytes);
  let document = new DOMParser().parseFromString(source, "application/xhtml+xml");
  if (document.querySelector("parsererror")) document = new DOMParser().parseFromString(source, "text/html") as unknown as XMLDocument;

  document.querySelectorAll(EPUB_UNSAFE_ELEMENTS).forEach((node) => node.remove());
  document.querySelectorAll("*").forEach((element) => {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
      if (/^javascript:/i.test(attribute.value.trim())) element.removeAttribute(attribute.name);
    }
  });

  const rewrite = (selector: string, attribute: string) => {
    document.querySelectorAll<HTMLElement>(selector).forEach((element) => {
      const href = element.getAttribute(attribute);
      if (!href || /^(?:data:|blob:|#)/i.test(href)) return;
      if (/^(?:https?:|\/\/)/i.test(href)) {
        element.removeAttribute(attribute);
        return;
      }
      const url = resourceUrl(resolveEpubPath(chapterPath, href).path);
      if (url) element.setAttribute(attribute, url);
      else element.removeAttribute(attribute);
    });
  };
  rewrite("img[src], source[src], audio[src], video[src]", "src");
  rewrite("video[poster]", "poster");
  rewrite('link[rel~="stylesheet"][href]', "href");
  rewrite("image[href]", "href");
  rewrite("image[xlink\\:href]", "xlink:href");
  rewrite("use[href]", "href");
  rewrite("use[xlink\\:href]", "xlink:href");
  document.querySelectorAll("[srcset]").forEach((element) => element.removeAttribute("srcset"));
  document.querySelectorAll('link:not([rel~="stylesheet"])').forEach((element) => element.remove());
  document.querySelectorAll<HTMLElement>("[style]").forEach((element) => {
    const sourceStyle = element.getAttribute("style") ?? "";
    const style = rewriteCssResources(sourceStyle, chapterPath, resourceUrl);
    if (style) element.setAttribute("style", style);
  });
  document.querySelectorAll("style").forEach((element) => {
    element.textContent = rewriteCssResources(element.textContent ?? "", chapterPath, resourceUrl);
  });
  applyManualLineMerges(document, manualLineMerges.filter((fix) => fix.chapterPath === chapterPath));
  if (smartLineMerge) normalizeHardLineBreaks(document);
  document.documentElement.setAttribute("data-nine-rings-epub-chapter", chapterPath);

  const palettes = {
    light: { background: "#fffdf9", text: "#25231f", link: "#315f9b" },
    sepia: { background: "#f4ecd8", text: "#403629", link: "#7b542c" },
    dark: { background: "#202124", text: "#e8eaed", link: "#8ab4f8" },
  } as const;
  const safeCustomBackground = customBackground && /^#[0-9a-f]{6}$/i.test(customBackground) ? customBackground : undefined;
  const palette: { background: string; text: string; link: string } = { ...palettes[theme], background: safeCustomBackground ?? palettes[theme].background };
  if (safeCustomBackground) {
    const darkBackground = isDarkColor(safeCustomBackground);
    palette.text = darkBackground ? "#edf0f2" : "#25231f";
    palette.link = darkBackground ? "#8ab4f8" : "#315f9b";
  }
  const style = document.createElement("style");
  style.textContent = `
    :root { color-scheme: ${theme === "dark" ? "dark" : "light"}; }
    html { background: ${palette.background}; color: ${palette.text}; font-size: ${fontSize}%; touch-action: pan-y; overscroll-behavior-x: none; }
    body { box-sizing: border-box; width: ${contentWidth}%; max-width: 48rem; min-height: 100vh; margin: 0 auto; padding: 2rem clamp(1.1rem, 5vw, 3rem) 5rem; font-family: ui-serif, Georgia, "Noto Serif CJK SC", serif; line-height: 1.75; overflow-wrap: anywhere; touch-action: pan-y; }
    img, svg, video { max-width: 100% !important; height: auto !important; }
    table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
    a { color: ${palette.link}; }
    pre { overflow-x: auto; white-space: pre-wrap; }
    mark.epub-search-hit { padding: 0 .08em; border-radius: .15em; background: #ffe082; color: #241c00; }
    mark.epub-search-current { outline: 2px solid #ef6c00; background: #ffca28; }
    mark.epub-highlight { padding: 0 .04em; border-radius: .12em; cursor: pointer; color: inherit; }
    mark.epub-highlight-target { outline: 2px solid #ef6c00; }
  `;
  const head = document.head ?? document.documentElement.insertBefore(document.createElement("head"), document.documentElement.firstChild);
  head.appendChild(style);
  return `<!doctype html>${new XMLSerializer().serializeToString(document.documentElement)}`;
}

export function EpubReader({ documentId, fullscreen: controlledFullscreen, onClose, initialHighlightId, onFullscreenChange, onCreateExcerpt, embedded = false }: Props) {
  const readerRef = useRef<HTMLElement>(null);
  const closingRef = useRef(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const focusControlsTimerRef = useRef<number | null>(null);
  const focusControlsVisibleRef = useRef(false);
  const themeLongPressTimerRef = useRef<number | null>(null);
  const themeLongPressTriggeredRef = useRef(false);
  const swipeNoticeTimerRef = useRef<number | null>(null);
  const preserveTextAnchor = useRef(false);
  const frameProgress = useRef(0);
  const chapterProgressRef = useRef<Record<string, number>>({});
  const pendingTargetScrollRef = useRef<"highlight" | "search" | null>(initialHighlightId ? "highlight" : null);
  const fullscreenRef = useRef(false);
  const [entry, setEntry] = useState<LocalEpubEntry | null>(null);
  const [book, setBook] = useState<ParsedEpub | null>(null);
  const [chapter, setChapter] = useState(0);
  const [fragment, setFragment] = useState<string | undefined>();
  const [contentWidth, setContentWidth] = useState(100);
  const [fontSize, setFontSize] = useState(100);
  const [theme, setTheme] = useState<LocalEpubEntry["theme"]>("light");
  const [themeBackgrounds, setThemeBackgrounds] = useState<NonNullable<LocalEpubEntry["themeBackgrounds"]>>({});
  const [colorPaletteTheme, setColorPaletteTheme] = useState<LocalEpubEntry["theme"] | null>(null);
  const [smartLineMerge, setSmartLineMerge] = useState(false);
  const [manualLineMerges, setManualLineMerges] = useState<LocalEpubLineMerge[]>([]);
  const [lineMergePanelOpen, setLineMergePanelOpen] = useState(false);
  const [swipeNotice, setSwipeNotice] = useState<string | null>(null);
  const [collapsedTocItems, setCollapsedTocItems] = useState<Set<string>>(() => new Set());
  const [scrollProgress, setScrollProgress] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [completedSearchQuery, setCompletedSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<EpubSearchMatch[]>([]);
  const [activeSearchIndex, setActiveSearchIndex] = useState(-1);
  const [highlights, setHighlights] = useState<LocalEpubHighlight[]>([]);
  const [bookmarks, setBookmarks] = useState<LocalEpubBookmark[]>([]);
  const [selection, setSelection] = useState<EpubSelection | null>(null);
  const [targetHighlightId, setTargetHighlightId] = useState(initialHighlightId ?? null);
  const [annotationOpen, setAnnotationOpen] = useState(false);
  const [localFullscreen, setLocalFullscreen] = useState(false);
  const fullscreen = controlledFullscreen ?? localFullscreen;
  const [toolsPanel, setToolsPanel] = useState<ReaderToolPanel>(null);
  const [focusControlsVisible, setFocusControlsVisible] = useState(false);
  const focusControlsHoverRef = useRef(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [tocOpen, setTocOpen] = useState(!embedded);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadRevision, setLoadRevision] = useState(0);
  const navigationPinned = tocOpen || toolsPanel !== null;
  const navigationPinnedRef = useRef(navigationPinned);
  navigationPinnedRef.current = navigationPinned;
  const previousNavigationPinnedRef = useRef(false);
  fullscreenRef.current = fullscreen;

  const applyFullscreenState = useCallback((next: boolean) => {
    fullscreenRef.current = next;
    if (controlledFullscreen === undefined) setLocalFullscreen(next);
    onFullscreenChange?.(next);
  }, [controlledFullscreen, onFullscreenChange]);

  const hideFocusControls = useCallback(() => {
    if (focusControlsTimerRef.current !== null) window.clearTimeout(focusControlsTimerRef.current);
    focusControlsTimerRef.current = null;
    focusControlsVisibleRef.current = false;
    setFocusControlsVisible(false);
  }, []);

  const showFocusControls = useCallback(() => {
    if (!fullscreenRef.current) return;
    if (focusControlsTimerRef.current !== null) window.clearTimeout(focusControlsTimerRef.current);
    focusControlsVisibleRef.current = true;
    setFocusControlsVisible(true);
    focusControlsTimerRef.current = window.setTimeout(hideFocusControls, 1000);
  }, [hideFocusControls]);

  useEffect(() => {
    // Opening a navigation panel must reveal its controls. Closing a panel by
    // tapping the reading surface should leave focus mode in its hidden state.
    if (fullscreen && !previousNavigationPinnedRef.current && navigationPinned) showFocusControls();
    previousNavigationPinnedRef.current = fullscreen && navigationPinned;
  }, [fullscreen, navigationPinned, showFocusControls]);

  const toggleFocusControls = useCallback(() => {
    if (!fullscreenRef.current) return;
    const navigationWasPinned = navigationPinnedRef.current;
    // State updaters may run twice in StrictMode. Keep timer side effects in
    // the event handler, with one synchronous visibility source for rapid taps.
    if (navigationWasPinned) {
      setTocOpen(false);
      setToolsPanel(null);
      navigationPinnedRef.current = false;
    }
    if (focusControlsVisibleRef.current || navigationWasPinned) hideFocusControls();
    else showFocusControls();
  }, [hideFocusControls, showFocusControls]);

  const handleFocusControlsEnter = useCallback(() => {
    if (!fullscreenRef.current) return;
    focusControlsHoverRef.current = true;
    if (focusControlsTimerRef.current !== null) window.clearTimeout(focusControlsTimerRef.current);
    if (!focusControlsVisibleRef.current) {
      focusControlsVisibleRef.current = true;
      setFocusControlsVisible(true);
    }
  }, []);
  const handleFocusControlsLeave = useCallback(() => {
    focusControlsHoverRef.current = false;
    if (!fullscreenRef.current || !focusControlsVisibleRef.current) return;
    if (focusControlsTimerRef.current !== null) window.clearTimeout(focusControlsTimerRef.current);
    focusControlsTimerRef.current = window.setTimeout(hideFocusControls, 1000);
  }, [hideFocusControls]);

  useEffect(() => {
    let cancelled = false;
    let releaseBook: (() => Promise<void>) | undefined;
    setLoading(true);
    setError(null);
    setBook(null);
    setEntry(null);
    void loadLocalEpub(documentId).then(async (stored) => {
      if (cancelled) return;
      releaseBook = stored.release;
      const parsed = stored.book;
      const [storedHighlights, storedBookmarks] = await Promise.all([
        listLocalEpubHighlights(documentId),
        listLocalEpubBookmarks(documentId),
      ]);
      if (cancelled) return;
      setEntry(stored.entry);
      setBook(parsed);
      const targetHighlight = storedHighlights.find((highlight) => highlight.id === initialHighlightId);
      const targetChapter = targetHighlight ? parsed.chapters.findIndex((item) => item.path === targetHighlight.anchor.chapterPath) : -1;
      const savedChapter = targetChapter >= 0 ? targetChapter : Math.max(0, Math.min(parsed.chapters.length - 1, stored.entry.chapter));
      const savedChapterPath = parsed.chapters[savedChapter].path;
      const savedChapterProgress = { ...stored.entry.chapterProgress };
      if (savedChapterProgress[savedChapterPath] === undefined) {
        savedChapterProgress[savedChapterPath] = stored.entry.scrollProgress ?? 0;
      }
      chapterProgressRef.current = savedChapterProgress;
      setChapter(savedChapter);
      const savedLocation = stored.entry.location?.split("#", 2);
      setFragment(savedLocation?.[0] === parsed.chapters[savedChapter].path ? savedLocation[1] : undefined);
      setFontSize(stored.entry.fontSize || 100);
      setContentWidth(normalizeEpubWidth(stored.entry.contentWidth));
      setTheme(stored.entry.theme || "light");
      setThemeBackgrounds(stored.entry.themeBackgrounds ?? {});
      setSmartLineMerge(Boolean(stored.entry.smartLineMerge));
      setManualLineMerges(stored.entry.manualLineMerges ?? []);
      frameProgress.current = savedChapterProgress[savedChapterPath] ?? 0;
      setScrollProgress(frameProgress.current);
      setHighlights(storedHighlights);
      setBookmarks(storedBookmarks);
      setTargetHighlightId(initialHighlightId ?? null);
      pendingTargetScrollRef.current = initialHighlightId ? "highlight" : null;
    }).catch((reason) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
      void releaseBook?.().catch(reason => console.warn("[EPUB] 保留近期阅读缓存失败:", reason));
      if (scrollSaveTimerRef.current !== null) window.clearTimeout(scrollSaveTimerRef.current);
      if (focusControlsTimerRef.current !== null) window.clearTimeout(focusControlsTimerRef.current);
      if (themeLongPressTimerRef.current !== null) window.clearTimeout(themeLongPressTimerRef.current);
      if (swipeNoticeTimerRef.current !== null) window.clearTimeout(swipeNoticeTimerRef.current);
    };
  }, [documentId, initialHighlightId, loadRevision]);

  const chapterResult = useMemo(() => {
    if (!book) return { content: null, error: null };
    try {
      const { resources, resourceUrl } = createIsolatedChapterResources(book);
      const html = safeChapterDocument(book, book.chapters[chapter].path, resourceUrl, fontSize, contentWidth, theme, themeBackgrounds[theme], smartLineMerge, manualLineMerges);
      return { content: { html, resources }, error: null };
    } catch (reason) {
      return { content: null, error: `准备 EPUB 章节失败：${reason instanceof Error ? reason.message : String(reason)}` };
    }
  }, [book, chapter, contentWidth, fontSize, manualLineMerges, smartLineMerge, theme, themeBackgrounds]);
  const displayError = error ?? chapterResult.error;
  const bridge = useIsolatedEpubFrame(!loading && !displayError && Boolean(chapterResult.content), receiveFrameEvent);
  const { send: sendFrame, beginChapterChange } = bridge;
  const [frameReady, setFrameReady] = useState(false);

  const tocTree = useMemo<EpubTocItem[]>(() => book
    ? (book.toc.length > 0 ? book.toc : book.chapters.map((item) => ({ label: item.title, path: item.path, href: item.path, fragment: undefined, children: [] })))
    : [], [book]);
  const collapsibleTocItems = useMemo(() => {
    const ids = new Set<string>();
    const visit = (items: EpubTocItem[], parentId = "toc") => items.forEach((item, index) => {
      const id = `${parentId}/${index}:${item.href}`;
      if (item.children.length > 0) ids.add(id);
      visit(item.children, id);
    });
    visit(tocTree);
    return ids;
  }, [tocTree]);
  const progress = book ? Math.round((chapter + 1) / book.chapters.length * 100) : 0;

  const readFrameScrollProgress = useCallback(() => frameProgress.current, []);

  const applyFrameScrollProgress = useCallback((progressValue: number) => {
    frameProgress.current = progressValue;
    sendFrame({ type: "seek", position: { progress: progressValue } });
  }, [sendFrame]);

  const goToChapter = useCallback((next: number, options?: {
    fragment?: string;
    scrollProgress?: number;
    restoreProgress?: boolean;
  }) => {
    if (!book) return;
    const targetChapter = Math.max(0, Math.min(book.chapters.length - 1, next));
    if (targetChapter !== chapter) beginChapterChange();
    const currentPath = book.chapters[chapter]?.path;
    if (currentPath) chapterProgressRef.current[currentPath] = readFrameScrollProgress();
    const targetPath = book.chapters[targetChapter].path;
    const targetProgress = options?.scrollProgress
      ?? (options?.fragment || options?.restoreProgress === false ? 0 : chapterProgressRef.current[targetPath] ?? 0);
    chapterProgressRef.current[targetPath] = targetProgress;
    if (scrollSaveTimerRef.current !== null) window.clearTimeout(scrollSaveTimerRef.current);
    frameProgress.current = targetProgress;
    setFragment(options?.fragment);
    setScrollProgress(targetProgress);
    setChapter(targetChapter);
    if (targetChapter === chapter) sendFrame({ type: "seek", position: { progress: targetProgress, fragment: options?.fragment } });
  }, [beginChapterChange, book, chapter, readFrameScrollProgress, sendFrame]);

  const changeChapter = useCallback((next: number) => {
    goToChapter(next);
  }, [goToChapter]);

  const scrollChapterToEdge = useCallback((edge: "start" | "end") => {
    if (!book) return;
    const progressAtEdge = edge === "start" ? 0 : 1;
    setFragment(undefined);
    setScrollProgress(progressAtEdge);
    chapterProgressRef.current[book.chapters[chapter].path] = progressAtEdge;
    applyFrameScrollProgress(progressAtEdge);
    showFocusControls();
  }, [applyFrameScrollProgress, book, chapter, showFocusControls]);

  const runSearch = useCallback((direction: 1 | -1 = 1) => {
    if (!book) return;
    const query = searchQuery.trim();
    if (!query) {
      setCompletedSearchQuery("");
      setSearchMatches([]);
      setActiveSearchIndex(-1);
      return;
    }
    let matches = searchMatches;
    if (query !== completedSearchQuery) {
      const needle = query.toLocaleLowerCase();
      matches = book.chapters.flatMap((_item, chapterIndex) => {
        const text = chapterPlainText(book, chapterIndex, smartLineMerge, manualLineMerges).toLocaleLowerCase();
        const chapterMatches: EpubSearchMatch[] = [];
        let from = 0;
        while (from <= text.length - needle.length) {
          const offset = text.indexOf(needle, from);
          if (offset < 0) break;
          chapterMatches.push({ chapter: chapterIndex, offset });
          from = offset + Math.max(1, needle.length);
        }
        return chapterMatches;
      });
      setCompletedSearchQuery(query);
      setSearchMatches(matches);
    }
    if (matches.length === 0) {
      setActiveSearchIndex(-1);
      return;
    }
    const nextIndex = query !== completedSearchQuery
      ? (direction === 1 ? 0 : matches.length - 1)
      : (activeSearchIndex + direction + matches.length) % matches.length;
    setActiveSearchIndex(nextIndex);
    pendingTargetScrollRef.current = "search";
    goToChapter(matches[nextIndex].chapter, { restoreProgress: false });
  }, [activeSearchIndex, book, completedSearchQuery, goToChapter, manualLineMerges, searchMatches, searchQuery, smartLineMerge]);

  const navigateTo = useCallback((path: string, targetFragment?: string) => {
    if (!book) return;
    const index = book.chapters.findIndex((item) => item.path === path);
    if (index < 0) return;
    goToChapter(index, { fragment: targetFragment });
  }, [book, goToChapter]);

  const persistProgress = useCallback(async (liveScrollProgress = scrollProgress) => {
    if (!entry || !book) return;
    const current = book.chapters[chapter];
    const boundedProgress = Math.max(0, Math.min(1, liveScrollProgress));
    chapterProgressRef.current[current.path] = boundedProgress;
    await updateLocalEpubProgress(entry.id, {
      chapter,
      location: `${current.path}${fragment ? `#${fragment}` : ""}`,
      contentWidth,
      fontSize,
      theme,
      themeBackgrounds,
      smartLineMerge,
      manualLineMerges,
      scrollProgress: boundedProgress,
      chapterProgress: { ...chapterProgressRef.current },
    });
  }, [book, chapter, entry, contentWidth, fontSize, fragment, manualLineMerges, scrollProgress, smartLineMerge, theme, themeBackgrounds]);

  useEffect(() => {
    if (closingRef.current) return;
    void persistProgress().catch((reason) => console.warn("[EPUB] 保存阅读进度失败:", reason));
  }, [persistProgress]);

  const closeReader = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    void persistProgress(readFrameScrollProgress())
      .catch((reason) => console.warn("[EPUB] 保存最终阅读进度失败:", reason))
      .finally(() => { if (mountedRef.current) onClose(); });
  }, [onClose, persistProgress, readFrameScrollProgress]);

  useEffect(() => {
    const flushLiveProgress = () => {
      if (!closingRef.current) void persistProgress(readFrameScrollProgress()).catch(() => {});
    };
    const handleVisibility = () => { if (document.visibilityState === "hidden") flushLiveProgress(); };
    window.addEventListener("pagehide", flushLiveProgress);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("pagehide", flushLiveProgress);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [persistProgress, readFrameScrollProgress]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const sidebar = readerRef.current?.closest('.desktop-reader-panel');
      if (sidebar && (sidebar.closest('[hidden], .sidebar-hidden') || !(event.target instanceof Node) || !sidebar.contains(event.target))) return;
      if (event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, button, [contenteditable=true]") && event.key !== "Escape") return;
      if (event.key === "Escape" && lineMergePanelOpen) {
        setLineMergePanelOpen(false);
      }
      else if (event.key === "Escape" && tocOpen) { event.preventDefault(); setTocOpen(false); }
      else if (event.key === "Escape" && fullscreen) {
        event.preventDefault();
        applyFullscreenState(false);
      }
      else if (event.key === "Escape") closeReader();
      else if (event.key === "ArrowLeft" || event.key === "PageUp") changeChapter(chapter - 1);
      else if (event.key === "ArrowRight" || event.key === "PageDown") changeChapter(chapter + 1);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [applyFullscreenState, changeChapter, chapter, closeReader, fullscreen, lineMergePanelOpen, tocOpen]);

  const showSwipeNotice = useCallback((message: string) => {
    if (swipeNoticeTimerRef.current !== null) window.clearTimeout(swipeNoticeTimerRef.current);
    setSwipeNotice(message);
    swipeNoticeTimerRef.current = window.setTimeout(() => {
      swipeNoticeTimerRef.current = null;
      setSwipeNotice(null);
    }, 1400);
  }, []);

  function receiveFrameEvent(event: EpubFrameEvent) {
    const chapterPath = book?.chapters[chapter]?.path;
    if (!chapterPath) return;
    if (event.type === "ready" || event.type === "scroll") {
      if (event.type === "ready") setFrameReady(true);
      frameProgress.current = event.progress;
      chapterProgressRef.current[chapterPath] = event.progress;
      if (scrollSaveTimerRef.current !== null) window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = window.setTimeout(() => setScrollProgress(event.progress), 160);
      return;
    }
    if (event.type === "selection") {
      const selection = event.selection;
      setSelection(selection ? { ...selection, text: selection.anchor.exact, anchor: { ...selection.anchor, chapterPath } } : null);
      return;
    }
    if (event.type === "highlight") {
      if (highlights.some(item => item.id === event.id && item.anchor.chapterPath === chapterPath)) {
        setTargetHighlightId(event.id);
        setAnnotationOpen(true);
      }
      return;
    }
    if (event.type === "link") {
      if (/^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(event.href.trim())) return;
      const target = resolveEpubPath(chapterPath, event.href);
      navigateTo(target.path || chapterPath, target.fragment);
      return;
    }
    if (event.type !== "gesture") return;
    if (event.action === "tap") {
      if (fullscreenRef.current) toggleFocusControls();
      else if (navigationPinnedRef.current) { setTocOpen(false); setToolsPanel(null); }
    } else if (event.action === "swipe-left") {
      if (chapter >= (book?.chapters.length ?? 0) - 1) showSwipeNotice("已经是最后一章");
      else changeChapter(chapter + 1);
    } else if (chapter <= 0) showSwipeNotice("已经是第一章");
    else changeChapter(chapter - 1);
  }

  const decorations = useMemo<Omit<EpubFrameDecorations, "reveal">>(() => {
    const chapterMatches = searchMatches.filter(match => match.chapter === chapter);
    const activeMatch = searchMatches[activeSearchIndex];
    return {
      highlights: highlights.filter(item => item.anchor.chapterPath === book?.chapters[chapter].path),
      targetId: targetHighlightId,
      search: { query: completedSearchQuery, occurrence: activeMatch ? chapterMatches.indexOf(activeMatch) : -1 },
    };
  }, [activeSearchIndex, book, chapter, completedSearchQuery, highlights, searchMatches, targetHighlightId]);
  const frameOptions = useRef({ decorations, fragment });
  useLayoutEffect(() => { frameOptions.current = { decorations, fragment }; });
  useLayoutEffect(() => {
    if (!bridge.connected || !chapterResult.content) return;
    setFrameReady(false);
    setSelection(null);
    const command: EpubFrameCommand = {
      type: "render", chapter: chapterResult.content, reflow: false,
      preserveTextAnchor: preserveTextAnchor.current,
      position: { progress: frameProgress.current, fragment: frameOptions.current.fragment },
      decorations: { ...frameOptions.current.decorations, reveal: pendingTargetScrollRef.current },
    };
    preserveTextAnchor.current = false;
    pendingTargetScrollRef.current = null;
    sendFrame(command);
  }, [bridge.connected, chapterResult.content, sendFrame]);

  useLayoutEffect(() => {
    if (!bridge.connected || !frameReady) return;
    sendFrame({ type: "decorate", decorations: { ...decorations, reveal: pendingTargetScrollRef.current } });
    pendingTargetScrollRef.current = null;
  }, [bridge.connected, decorations, frameReady, sendFrame]);

  const ensureHighlight = useCallback(async () => {
    if (!entry || !selection) throw new Error("请先选择 EPUB 文字");
    const existing = highlights.find((item) => item.anchor.chapterPath === selection.anchor.chapterPath
      && item.anchor.start === selection.anchor.start && item.anchor.end === selection.anchor.end);
    if (existing) return existing;
    const created = await addLocalEpubHighlight(entry.id, selection.anchor);
    setHighlights((current) => [...current, created]);
    setTargetHighlightId(created.id);
    return created;
  }, [entry, highlights, selection]);

  const saveHighlight = useCallback(async () => {
    setActionBusy(true);
    try {
      await ensureHighlight();
      sendFrame({ type: "clear-selection" });
      setSelection(null);
      setAnnotationOpen(true);
    } finally { setActionBusy(false); }
  }, [ensureHighlight, sendFrame]);

  const createExcerpt = useCallback(async () => {
    if (!onCreateExcerpt || !entry || !book || !selection) return;
    setActionBusy(true);
    try {
      const highlight = await ensureHighlight();
      await onCreateExcerpt({
        epubId: entry.id,
        epubName: book.title,
        chapter: chapter + 1,
        chapterTitle: book.chapters[chapter].title,
        selectedText: selection.text,
        highlightId: highlight.id,
        anchor: selection.anchor,
      });
      applyFullscreenState(false);
    } finally { setActionBusy(false); }
  }, [applyFullscreenState, book, chapter, ensureHighlight, entry, onCreateExcerpt, selection]);

  const rememberViewportForReflow = useCallback(() => { preserveTextAnchor.current = true; }, []);

  const addManualLineMerge = useCallback(() => {
    if (!book || !selection?.lineMergeBoundary) return;
    rememberViewportForReflow();
    const fix: LocalEpubLineMerge = {
      id: globalThis.crypto?.randomUUID?.() ?? `merge-${Date.now().toString(36)}`,
      chapterPath: book.chapters[chapter].path,
      ...selection.lineMergeBoundary,
      createdAt: new Date().toISOString(),
    };
    setManualLineMerges((current) => [...current, fix]);
    sendFrame({ type: "clear-selection" });
    setSelection(null);
    showSwipeNotice("已合并此处断行");
  }, [book, chapter, rememberViewportForReflow, selection, sendFrame, showSwipeNotice]);

  const removeManualLineMerge = useCallback((id: string) => {
    rememberViewportForReflow();
    setManualLineMerges((current) => current.filter((fix) => fix.id !== id));
  }, [rememberViewportForReflow]);

  const toggleBookmark = useCallback(async () => {
    if (!entry || !book) return;
    const existing = bookmarks.find((item) => item.chapter === chapter);
    if (existing) {
      await deleteLocalEpubBookmark(existing.id);
      setBookmarks((current) => current.filter((item) => item.id !== existing.id));
      return;
    }
    const created = await addLocalEpubBookmark({
      epubId: entry.id,
      chapter,
      chapterPath: book.chapters[chapter].path,
      scrollProgress,
      label: `${book.chapters[chapter].title} · ${Math.round(scrollProgress * 100)}%`,
    });
    setBookmarks((current) => [...current, created]);
  }, [book, bookmarks, chapter, entry, scrollProgress]);

  const toggleFullscreen = useCallback(() => {
    if (!fullscreen) {
      setTocOpen(false);
      setToolsPanel(null);
      setAnnotationOpen(false);
      setLineMergePanelOpen(false);
    }
    hideFocusControls();
    applyFullscreenState(!fullscreen);
  }, [applyFullscreenState, fullscreen, hideFocusControls]);

  const activeHighlight = highlights.find((item) => item.id === targetHighlightId) ?? null;
  const currentBookmark = bookmarks.some((item) => item.chapter === chapter);

  const startThemeLongPress = (value: LocalEpubEntry["theme"]) => {
    if (themeLongPressTimerRef.current !== null) window.clearTimeout(themeLongPressTimerRef.current);
    themeLongPressTriggeredRef.current = false;
    themeLongPressTimerRef.current = window.setTimeout(() => {
      themeLongPressTriggeredRef.current = true;
      setTheme(value);
      setColorPaletteTheme(value);
      themeLongPressTimerRef.current = null;
    }, 500);
  };

  const endThemeLongPress = () => {
    if (themeLongPressTimerRef.current !== null) window.clearTimeout(themeLongPressTimerRef.current);
    themeLongPressTimerRef.current = null;
  };

  const renderTocItems = (items: EpubTocItem[], depth = 0, parentId = "toc"): ReactNode => items.map((item, index) => {
    const nodeId = `${parentId}/${index}:${item.href}`;
    const itemChapter = book?.chapters.findIndex((candidate) => candidate.path === item.path) ?? -1;
    const hasChildren = item.children.length > 0;
    const collapsed = collapsedTocItems.has(nodeId);
    return (
      <div className="pdf-outline-node epub-toc-node" key={nodeId}>
        <div className="epub-toc-row" style={{ paddingInlineStart: `${4 + depth * 14}px` }}>
          {hasChildren
            ? <button type="button" className="epub-toc-disclosure" aria-label={`${collapsed ? "展开" : "折叠"} ${item.label}`} aria-expanded={!collapsed} onClick={() => setCollapsedTocItems((current) => {
              const next = new Set(current);
              if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
              return next;
            })}><EditorFoldIcon outline expanded={!collapsed} /></button>
            : <span className="epub-toc-disclosure-placeholder" />}
          <button type="button" className={`epub-toc-link${itemChapter === chapter ? " active" : ""}`} onClick={() => { navigateTo(item.path, item.fragment); if (embedded) setTocOpen(false); }}>{item.label}</button>
        </div>
        {hasChildren && !collapsed && renderTocItems(item.children, depth + 1, nodeId)}
      </div>
    );
  });

  return (
    <section ref={readerRef} data-reader-escape-open={navigationPinned ? "true" : undefined} className={`pdf-reader epub-reader epub-theme-${theme}${fullscreen ? " epub-reader-focus" : ""}${focusControlsVisible || (fullscreen && navigationPinned) ? " epub-focus-controls-visible" : ""}`} aria-label="EPUB 阅读器">
      <ReaderToolbar
        format="EPUB" title={book?.title ?? entry?.name ?? "EPUB 阅读器"} onClose={closeReader}
        activePanel={toolsPanel} onPanelChange={(panel) => { if (!panel) showFocusControls(); setToolsPanel(panel); if (panel) setTocOpen(false); }}
        libraryActions={<><button type="button" className={tocOpen ? "active" : ""} onClick={() => { if (tocOpen) showFocusControls(); setToolsPanel(null); setTocOpen((open) => !open); }} aria-label="EPUB 目录" aria-expanded={tocOpen}>目录</button>
        <button type="button" data-reader-trigger="bookmarks" className={toolsPanel === "bookmarks" ? "active" : ""} aria-expanded={toolsPanel === "bookmarks"} onClick={(event) => { event.stopPropagation(); const closing = toolsPanel === "bookmarks"; if (closing) showFocusControls(); setTocOpen(false); setToolsPanel((panel) => panel === "bookmarks" ? null : "bookmarks"); }} aria-label="打开 EPUB 书签"><ToolbarIcon name="bookmark" />书签{bookmarks.length > 0 ? ` ${bookmarks.length}` : ""}</button></>}
        focusAction={<button type="button" className={fullscreen ? "epub-focus-exit" : undefined} onClick={() => void toggleFullscreen()} aria-label={fullscreen ? "退出 EPUB 专注模式" : "进入 EPUB 专注模式"}><ToolbarIcon name={fullscreen ? "compress" : "expand"} /></button>}
        onMouseEnter={handleFocusControlsEnter}
        onMouseLeave={handleFocusControlsLeave}
        navigation={<div className="pdf-page-controls epub-chapter-controls">
          <button type="button" onClick={() => scrollChapterToEdge("start")} disabled={!book} aria-label="回到本章顶部" title="回到本章顶部"><ToolbarIcon name="pageTop" /></button>
          <button type="button" onClick={() => changeChapter(chapter - 1)} aria-label="上一章" disabled={!book || chapter <= 0}><ToolbarIcon name="chevronLeft" /></button>
          <span>{book ? `${chapter + 1}/${book.chapters.length}` : "–/–"}</span>
          <button type="button" onClick={() => changeChapter(chapter + 1)} aria-label="下一章" disabled={!book || chapter >= book.chapters.length - 1}><ToolbarIcon name="chevronRight" /></button>
          <button type="button" onClick={() => scrollChapterToEdge("end")} disabled={!book} aria-label="跳到本章末尾" title="跳到本章末尾"><ToolbarIcon name="pageBottom" /></button>
        </div>}
        bookmarks={book ? <>
          <button type="button" className="epub-bookmark-current" onClick={() => void toggleBookmark()}>
            {currentBookmark ? "取消本章书签" : "添加当前位置书签"}
          </button>
          <div className="epub-bookmark-list">
            {bookmarks.length === 0 && <p>还没有书签，可添加当前位置，方便下次继续阅读。</p>}
            {bookmarks.map((bookmark) => (
              <div className={`epub-annotation-item epub-reading-list-item${bookmark.chapter === chapter ? " is-current" : ""}`} key={bookmark.id}>
                <button type="button" className="epub-reading-list-link" onClick={() => {
                  goToChapter(bookmark.chapter, { scrollProgress: bookmark.scrollProgress });
                  if (window.matchMedia("(max-width: 768px)").matches) setToolsPanel(null);
                }}>
                  <span className="epub-reading-list-title">{bookmark.label === `${book.chapters[bookmark.chapter]?.title} · ${Math.round(bookmark.scrollProgress * 100)}%` ? book.chapters[bookmark.chapter]?.title ?? bookmark.label : bookmark.label}</span>
                  <span className="epub-reading-list-meta">第 {bookmark.chapter + 1} 章 · 章内 {Math.round(bookmark.scrollProgress * 100)}%{bookmark.chapter === chapter && <span className="epub-reading-current-label">当前章</span>}</span>
                </button>
                <button type="button" className="epub-reading-list-delete" aria-label={`删除书签 ${bookmark.label}`} onClick={() => void deleteLocalEpubBookmark(bookmark.id).then(() => setBookmarks((current) => current.filter((item) => item.id !== bookmark.id)))}><ToolbarIcon name="trash" /></button>
              </div>
            ))}
          </div>
        </> : undefined}
        annotations={book ? <div className="epub-highlight-list">
          {highlights.length === 0 && <p className="epub-reading-list-empty">还没有高亮，选中正文文字后可添加高亮和备注。</p>}
          {highlights.map((highlight) => {
            const targetChapter = book.chapters.findIndex((item) => item.path === highlight.anchor.chapterPath);
            return <div className="epub-annotation-item epub-reading-list-item" key={highlight.id}>
              <button type="button" className="epub-reading-list-link" disabled={targetChapter < 0} onClick={() => {
                pendingTargetScrollRef.current = "highlight";
                goToChapter(targetChapter);
                setTargetHighlightId(highlight.id);
                setToolsPanel(null);
                setAnnotationOpen(true);
              }}>
                <span className="epub-reading-list-title">{highlight.anchor.exact}</span>
                <span className="epub-reading-list-meta">{targetChapter >= 0 ? `第 ${targetChapter + 1} 章 · ${book.chapters[targetChapter].title}` : "原章节不可用"}</span>
                {highlight.note && <span className="epub-reading-list-note">{highlight.note}</span>}
              </button>
              <button type="button" className="epub-reading-list-delete" aria-label={`删除高亮 ${highlight.anchor.exact}`} onClick={() => void deleteLocalEpubHighlight(highlight.id).then(() => setHighlights((current) => current.filter((item) => item.id !== highlight.id)))}><ToolbarIcon name="trash" /></button>
            </div>;
          })}
        </div> : undefined}
        appearance={<>
          <div className="reader-tool-section"><p>文字大小</p><div className="epub-font-controls" aria-label="EPUB 字号">
          <button type="button" onClick={() => setFontSize((size) => Math.max(70, size - 10))} disabled={fontSize <= 70}>A−</button>
          <span>{fontSize}%</span>
          <button type="button" onClick={() => setFontSize((size) => Math.min(180, size + 10))} disabled={fontSize >= 180}>A＋</button>
        </div></div>
          <div className="reader-tool-section"><p>正文宽度</p><div className="epub-width-controls">
          <input type="range" aria-label="EPUB 正文宽度" min="60" max="100" step="5" value={contentWidth} onChange={(event) => setContentWidth(normalizeEpubWidth(Number(event.target.value)))} />
          <span>{contentWidth}%</span>
          <button type="button" onClick={() => setContentWidth(100)} disabled={contentWidth === 100}>恢复默认宽度</button>
          </div><p>每本书单独记住，换章保持宽度，不改变字号。</p></div>
          <div className="reader-tool-section"><p>背景主题</p><div className="epub-theme-controls" aria-label="EPUB 主题">
          {(["light", "sepia", "dark"] as const).map((value) => (
            <button key={value} type="button" className={theme === value ? "active" : ""} aria-pressed={theme === value} onPointerDown={() => startThemeLongPress(value)} onPointerUp={endThemeLongPress} onPointerCancel={endThemeLongPress} onPointerLeave={endThemeLongPress} onContextMenu={(event) => event.preventDefault()} onClick={() => {
              if (themeLongPressTriggeredRef.current) { themeLongPressTriggeredRef.current = false; return; }
              setTheme(value);
            }} aria-label={`${value === "light" ? "浅色" : value === "sepia" ? "护眼" : "深色"}主题`}>
              <span className="reader-theme-swatch" aria-hidden="true" style={{ background: themeBackgrounds[value] ?? EPUB_THEME_DEFAULT_BACKGROUNDS[value] }} />
              {value === "light" ? "浅色" : value === "sepia" ? "护眼" : "深色"}
            </button>
          ))}
        </div><p className="reader-tool-help">长按任一主题按钮，可自定义背景颜色。</p></div>
          <div className="reader-tool-section"><p>断行处理</p><div className="epub-font-controls"><button type="button" className={smartLineMerge ? "active epub-line-merge-toggle" : "epub-line-merge-toggle"} aria-pressed={smartLineMerge} aria-label="智能合并 EPUB 硬换行" title="智能合并硬换行" onClick={() => { rememberViewportForReflow(); setSmartLineMerge((enabled) => !enabled); }}>{smartLineMerge ? "智能合并 · 开" : "智能合并 · 关"}</button>
        <button type="button" className={lineMergePanelOpen ? "active epub-line-merge-toggle" : "epub-line-merge-toggle"} aria-label="管理 EPUB 人工断行修复" onClick={() => { setToolsPanel(null); setLineMergePanelOpen((open) => !open); }}>人工修复{manualLineMerges.length ? ` ${manualLineMerges.length}` : ""}</button></div></div>
        </>}
        search={<form className="pdf-search epub-search" role="search" onSubmit={(event) => { event.preventDefault(); runSearch(1); }}>
          <input
            type="search"
            aria-label="搜索 EPUB"
            placeholder="搜索全文"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          <button type="button" aria-label="上一个 EPUB 搜索结果" disabled={searchMatches.length === 0} onClick={() => runSearch(-1)}>↑</button>
          <button type="submit" aria-label="下一个 EPUB 搜索结果">↓</button>
          <span>{completedSearchQuery ? (searchMatches.length > 0 ? `${activeSearchIndex + 1}/${searchMatches.length}` : "未找到") : ""}</span>
        </form>}
      />
      <div className="pdf-reader-body">
        {tocOpen && book && (
          <aside className="pdf-outline epub-outline" aria-label="EPUB 目录">
            <div className="pdf-outline-heading">
              <strong>目录</strong>
              <div className="epub-outline-actions">
                <span className="epub-outline-progress">第 {chapter + 1} / {book.chapters.length} 章</span>
                <button type="button" title="展开全部 EPUB 目录" aria-label="展开全部 EPUB 目录" disabled={collapsibleTocItems.size === 0} onClick={() => setCollapsedTocItems(new Set())}>＋</button>
                <button type="button" title="折叠全部 EPUB 目录" aria-label="折叠全部 EPUB 目录" disabled={collapsibleTocItems.size === 0} onClick={() => setCollapsedTocItems(new Set(collapsibleTocItems))}>−</button>
              </div>
            </div>
            <div className="pdf-outline-list">
              {renderTocItems(tocTree)}
            </div>
          </aside>
        )}
        <main className="epub-reading-viewport">
          {loading && <div className="pdf-reader-message">正在打开 EPUB…</div>}
          {displayError && <div className="pdf-reader-message pdf-reader-error"><strong>无法打开 EPUB</strong><span>{displayError}</span><button type="button" onClick={() => setLoadRevision((revision) => revision + 1)}>重试打开</button></div>}
          {!loading && !displayError && chapterResult.content && (
            <iframe
              ref={bridge.iframe}
              key={bridge.src}
              style={{ visibility: frameReady ? undefined : "hidden" }}
              className="epub-chapter-frame"
              title={book?.chapters[chapter].title ?? "EPUB 章节"}
              sandbox="allow-scripts"
              src={bridge.src}
            />
          )}
          {!loading && !displayError && book && (
            <nav className="epub-bottom-navigation" aria-label="EPUB 章节导航">
              <button type="button" onClick={() => { showFocusControls(); changeChapter(chapter - 1); }} disabled={chapter <= 0}>← 上一章</button>
              {fullscreen && <button type="button" className="epub-focus-edge-button" onClick={() => scrollChapterToEdge("start")} aria-label="回到本章顶部">⤒ 顶端</button>}
              <span>{book.chapters[chapter].title} · {progress}%</span>
              {fullscreen && <button type="button" className="epub-focus-edge-button" onClick={() => scrollChapterToEdge("end")} aria-label="跳到本章末尾">末尾 ⤓</button>}
              <button type="button" onClick={() => { showFocusControls(); changeChapter(chapter + 1); }} disabled={chapter >= book.chapters.length - 1}>下一章 →</button>
            </nav>
          )}
        </main>
      </div>
      {swipeNotice && <div className="epub-swipe-notice" role="status">{swipeNotice}</div>}
      {colorPaletteTheme && (
        <aside className="epub-background-palette" role="dialog" aria-modal="true" aria-label="EPUB 背景色板">
          <header><strong>自定义{colorPaletteTheme === "light" ? "浅色" : colorPaletteTheme === "sepia" ? "护眼" : "深色"}背景</strong><button type="button" aria-label="关闭 EPUB 背景色板" onClick={() => setColorPaletteTheme(null)}>×</button></header>
          <div className="epub-background-swatches">
            {EPUB_BACKGROUND_PRESETS.map((color) => <button key={color} type="button" aria-label={`选择背景色 ${color}`} className={themeBackgrounds[colorPaletteTheme] === color ? "active" : ""} style={{ backgroundColor: color }} onClick={() => setThemeBackgrounds((current) => ({ ...current, [colorPaletteTheme]: color }))} />)}
          </div>
          <label>自定义颜色<input type="color" aria-label="自定义 EPUB 背景色" value={themeBackgrounds[colorPaletteTheme] ?? EPUB_THEME_DEFAULT_BACKGROUNDS[colorPaletteTheme]} onChange={(event) => setThemeBackgrounds((current) => ({ ...current, [colorPaletteTheme]: event.target.value }))} /></label>
          <button type="button" onClick={() => setThemeBackgrounds((current) => {
            const next = { ...current };
            delete next[colorPaletteTheme];
            return next;
          })}>恢复该主题默认背景</button>
        </aside>
      )}
      {selection && (
        <div className="epub-selection-actions">
          <span>{selection.text.length} 字</span>
          {selection.lineMergeBoundary && <button type="button" disabled={actionBusy} onClick={addManualLineMerge}>合并此处断行</button>}
          <button type="button" disabled={actionBusy} onClick={() => void saveHighlight()}>高亮</button>
          {onCreateExcerpt && <button type="button" disabled={actionBusy} onClick={() => void createExcerpt()}>摘录到笔记</button>}
        </div>
      )}
      {lineMergePanelOpen && (
        <aside className="epub-line-merge-panel" role="dialog" aria-modal="true" aria-label="EPUB 人工断行修复">
          <header><strong>人工断行修复</strong><button type="button" aria-label="关闭 EPUB 人工断行修复" onClick={() => setLineMergePanelOpen(false)}>×</button></header>
          <p>跨断行选中前后文字，再点击“合并此处断行”。修复只影响阅读显示。</p>
          <div className="epub-line-merge-list">
            {manualLineMerges.length === 0 && <span>还没有人工修复</span>}
            {manualLineMerges.map((fix) => <div key={fix.id}>
              <button type="button" onClick={() => {
                const targetChapter = book?.chapters.findIndex((item) => item.path === fix.chapterPath) ?? -1;
                if (targetChapter >= 0) goToChapter(targetChapter);
                setLineMergePanelOpen(false);
              }}>{fix.left.slice(-24)} <b>⌁</b> {fix.right.slice(0, 24)}</button>
              <button type="button" aria-label={`撤销断行修复 ${fix.left.slice(-12)}`} onClick={() => removeManualLineMerge(fix.id)}>×</button>
            </div>)}
          </div>
        </aside>
      )}
      {annotationOpen && activeHighlight && (
        <aside className="epub-note-popover" aria-label="EPUB 高亮备注">
          <strong>{activeHighlight.anchor.exact}</strong>
          <label>颜色<input type="color" value={activeHighlight.color} onChange={(event) => void updateLocalEpubHighlight(activeHighlight.id, { color: event.target.value }).then((updated) => setHighlights((current) => current.map((item) => item.id === updated.id ? updated : item)))} /></label>
          <textarea aria-label="EPUB 高亮备注" defaultValue={activeHighlight.note ?? ""} placeholder="添加备注…" onBlur={(event) => void updateLocalEpubHighlight(activeHighlight.id, { note: event.target.value }).then((updated) => setHighlights((current) => current.map((item) => item.id === updated.id ? updated : item)))} />
          <button type="button" onClick={() => setAnnotationOpen(false)}>完成</button>
        </aside>
      )}

    </section>
  );
}

export default EpubReader;
