import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  TextLayer,
  type PDFDocumentProxy,
  type PageViewport,
} from "pdfjs-dist";
import { openReaderPdf, type PdfLoadingTask } from "../lib/pdf-loading-task";
import { ToolbarIcon } from "./ToolbarIcon";
import "pdfjs-dist/web/pdf_viewer.css";
import {
  createBrowserPreviewMatcher,
  type PreviewSearchOptions,
} from "../lib/local-files/browser-preview";
import type { ContinuousPdfHandle } from "./FileBrowserPdfContinuous";
const FileBrowserPdfContinuous = lazy(() =>
  import("./FileBrowserPdfContinuous").then((module) => ({
    default: module.FileBrowserPdfContinuous,
  })),
);
import { usePdfHand } from "../hooks/usePdfHand";
import { usePdfContentWidth } from "./usePdfContentWidth";
import { FileBrowserPdfThumbnails } from "./FileBrowserPdfThumbnails";
import { useReaderPreviewNavigation } from "./ReaderPreviewNavigation";
import { fingerprintReadingFile } from "../lib/reading-backup-format";
import { pdfMetadataRows, type MediaMetadataReader } from "../lib/local-files/media-metadata";
import { PdfBlobRange } from "../lib/local-files/pdf-blob-range";
import { pdfSpread, pdfSpreadRange, type PdfSpread } from "../lib/local-files/pdf-spread";
import { lockedPdfScale, normalizePdfWidth } from "../lib/reader-width";
import { resolvePdfPage } from "../lib/local-files/pdf-page-labels";
import {
  alignPdfTextVariants,
  bindPdfPreviewCopy,
} from "../lib/local-files/pdf-preview-selection";
import {
  FileBrowserReaderChrome,
  FileBrowserReaderSizeControls,
  type PreviewReaderHeader,
  usePreviewReaderPanels,
} from "./FileBrowserReaderChrome";
import { FileBrowserReaderOutline } from "./FileBrowserReaderOutline";
import { FileBrowserReaderSearch } from "./FileBrowserReaderSearch";
import { readerCitation } from "../lib/local-files/reader-citation";
import { browserSettings } from "../lib/local-files/browser-settings";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import {
  readReaderPreviewState,
  saveReaderPreviewState,
} from "../lib/local-files/reader-preview-state";

function destinationOffset(view: PageViewport, destination: unknown[]) {
  const kind = (destination[1] as { name?: string } | undefined)?.name;
  if (kind === "Fit" || kind === "FitB") return { left: 0, top: 0 };
  const coordinate = (index: number, fallback: number) => {
    const value = destination[index];
    return typeof value === "number" && Number.isFinite(value)
      ? value
      : fallback;
  };
  const [left, bottom, right, top] = view.viewBox;
  let x1 = left,
    y1 = top,
    x2 = left,
    y2 = top;
  switch (kind) {
    case "XYZ":
      x1 = x2 = coordinate(2, left);
      y1 = y2 = coordinate(3, top);
      break;
    case "FitH":
    case "FitBH":
      y1 = y2 = coordinate(2, top);
      x2 = right;
      break;
    case "FitV":
    case "FitBV":
      x1 = x2 = coordinate(2, left);
      y2 = bottom;
      break;
    case "FitR":
      x1 = coordinate(2, left);
      y1 = coordinate(3, bottom);
      x2 = coordinate(4, right);
      y2 = coordinate(5, top);
      break;
    default:
      return { left: 0, top: 0 };
  }
  const first = view.convertToViewportPoint(x1, y1);
  const last = view.convertToViewportPoint(x2, y2);
  return {
    left: Math.max(0, Math.min(first[0], last[0])),
    top: Math.max(0, Math.min(first[1], last[1])),
  };
}

/** Read-only preview that supports continuous and single-page reading. */
export function FileBrowserPreviewPdf({
  blob,
  header,
  fallback,
  showTools,
  dockSettings,
  focusMode,
  toolsHidden,
  onMetadata,
  identity = "pdf",
  settings = browserSettings(),
}: {
  blob: Blob;
  header: PreviewReaderHeader;
  fallback?: ReactNode;
  showTools?: () => void;
  dockSettings?: BrowserSettingsStore;
  focusMode?: boolean;
  toolsHidden?: boolean;
  /** Receives a reader over the loaded document, or null when it is unavailable. */
  onMetadata?: (read: MediaMetadataReader | null) => void;
  identity?: string;
  settings?: BrowserSettingsStore;
}) {
  const panels = usePreviewReaderPanels();
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1),
    [zoom, setZoom] = useState(0);
  const zoomChoices = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];
  const [pageLabels, setPageLabels] = useState<string[]>([]);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [searchOptions, setSearchOptions] = useState<PreviewSearchOptions>({});
  const [density, setDensity] = useState(() => window.devicePixelRatio || 1);
  const [width, setWidth] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(true);
  const [outline, setOutline] = useState<
    Array<{ title: string; dest: unknown; depth: number }>
  >([]);
  const [query, setQuery] = useState(""),
    [results, setResults] = useState<
      Array<{ page: number; snippet: string; from: number; to: number }>
    >([]),
    [searching, setSearching] = useState(false),
    [searched, setSearched] = useState(0),
    [searchError, setSearchError] = useState("");
  const searchInput = useRef<HTMLInputElement>(null),
    pageInput = useRef<HTMLInputElement>(null);
  const [activeHit, setActiveHit] = useState(-1);
  const searchEpoch = useRef(0),
    fingerprint = useRef(""),
    restore = useRef<{ top: number; left: number } | null>(null),
    ready = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const textView = useRef<{
    page: number;
    divs: HTMLElement[];
    items: string[];
  } | null>(null);
  const [textRevision, setTextRevision] = useState(0);
  const stopLoading = useRef(() => {});
  const lastScroll = useRef({ top: 0, left: 0 });
  const [notice, setNotice] = useState("");
  const live = useRef({ page, zoom, settings, identity });
  live.current = { page, zoom, settings, identity };
  const continuousHandle = useRef<ContinuousPdfHandle | null>(null);
  const destinationRequest = useRef(0);
  const pendingDestination = useRef<{ page: number; value: unknown[] } | null>(
    null,
  );
  const paintedPage = useRef<{ page: number; view: PageViewport } | null>(null);
  const resizeAnchor = useRef<{ page: number; x: number; y: number } | null>(
    null,
  );
  const [thumbnails, setThumbnails] = useState(false),
    [height, setHeight] = useState(0);
  const reading = useReaderPreviewNavigation(
    settings,
    identity,
    fingerprint.current,
    () => {
      const point = continuousHandle.current?.location();
      return {
        page: point?.page ?? live.current.page,
        top:
          point?.top ?? viewport.current?.scrollTop ?? lastScroll.current.top,
        label: `第 ${point?.page ?? live.current.page} 页`,
      };
    },
    (point) => {
      destinationRequest.current++;
      pendingDestination.current = null;
      resizeAnchor.current = null;
      restore.current = { top: point.top, left: 0 };
      ready.current = false;
      continuousHandle.current?.jump(point.page, point.top);
      if (point.page === page && viewport.current) {
        viewport.current.scrollTop = point.top;
        ready.current = true;
      } else setPage(point.page);
    },
    true,
  );
  const contentWidth = usePdfContentWidth(doc, reading.extras.fitContent, page, reading.extras.rotation,
    reading.extras.continuous ? reading.extras.spread : "none");
  const persist = () => {
    if (!fingerprint.current) return;
    const value = live.current;
    const point = continuousHandle.current?.location();
    try {
      saveReaderPreviewState(value.settings, value.identity, {
        fingerprint: fingerprint.current,
        page: point?.page ?? value.page,
        zoom: value.zoom,
        top:
          point?.top ??
          (ready.current && viewport.current
            ? viewport.current.scrollTop
            : (restore.current?.top ?? lastScroll.current.top)),
        left:
          point?.left ??
          (ready.current && viewport.current
            ? viewport.current.scrollLeft
            : (restore.current?.left ?? lastScroll.current.left)),
        font: 100,
        ...(reading.extras.continuous ? { continuous: true } : {}),
      });
    } catch {
      setNotice("无法保存 PDF 阅读位置，本次阅读仍可继续。");
    }
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  useEffect(() => {
    if (doc) persistRef.current();
  }, [doc, page, zoom, reading.extras.continuous]);
  const revealDestination = (view: PageViewport, destination: unknown[]) => {
    const root = viewport.current;
    if (!root) return;
    const offset = destinationOffset(view, destination);
    root.scrollTo(offset.left, offset.top);
    lastScroll.current = { left: root.scrollLeft, top: root.scrollTop };
  };
  const jump = (value: number, destination?: unknown[]) => {
    if (!doc || value < 1 || value > doc.numPages) return;
    destinationRequest.current++;
    resizeAnchor.current = null;
    pendingDestination.current = destination
      ? { page: value, value: destination }
      : null;
    if (destination || value !== page) {
      reading.record();
      persist();
    }
    if (continuousHandle.current) {
      if (destination)
        continuousHandle.current.jumpDestination(value, destination);
      else continuousHandle.current.jump(value);
      pendingDestination.current = null;
    } else if (!reading.extras.continuous && value === page && ready.current) {
      const painted = paintedPage.current;
      if (destination && painted?.page === value)
        revealDestination(painted.view, destination);
      else viewport.current?.scrollTo(0, 0);
      pendingDestination.current = null;
      return;
    }
    ready.current = false;
    restore.current = { top: 0, left: 0 };
    setPage(value);
  };
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  const followDestination = useCallback(
    (value: unknown, errorMessage: string) => {
      if (!doc) return;
      const request = ++destinationRequest.current;
      void (async () => {
        const destination =
          typeof value === "string" ? await doc.getDestination(value) : value;
        if (!Array.isArray(destination) || !destination[1]?.name)
          throw new Error(errorMessage);
        const index =
          typeof destination[0] === "number"
            ? destination[0]
            : await doc.getPageIndex(destination[0]);
        if (!Number.isInteger(index) || index < 0 || index >= doc.numPages)
          throw new Error(errorMessage);
        if (destinationRequest.current === request)
          jumpRef.current(index + 1, destination);
      })().catch(() => {
        if (destinationRequest.current === request) setNotice(errorMessage);
      });
    },
    [doc],
  );
  const clearSearchResults = () => {
    searchEpoch.current++;
    setSearching(false);
    setActiveHit(-1);
    setResults([]);
    setSearchError("");
  };
  const find = async () => {
    const needle = query.trim(),
      epoch = ++searchEpoch.current;
    setResults([]);
    setActiveHit(-1);
    setSearched(0);
    setSearchError("");
    if (!doc || !needle) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const matchesIn = createBrowserPreviewMatcher(needle, searchOptions);
    const found: Array<{
      page: number;
      snippet: string;
      from: number;
      to: number;
    }> = [];
    try {
      for (let index = 1; index <= doc.numPages; index++) {
        if (searchEpoch.current !== epoch) return;
        const item = await doc.getPage(index);
        const text = await item.getTextContent();
        if (searchEpoch.current !== epoch) return;
        const content = text.items.flatMap(item => "str" in item && item.str ? [item.str] : []).join(" ");
        const before = found.length;
        for (const match of matchesIn(content, 1000 - found.length).matches) {
          found.push({
            page: index,
            from: match.from,
            to: match.to,
            snippet: content.slice(Math.max(0, match.from - 30), match.to + 60),
          });
        }
        if (index !== live.current.page) item.cleanup();
        setSearched(index);
        if (before !== found.length) setResults([...found]);
        if (found.length >= 1000) {
          setSearchError("已达到1000条结果上限，请缩小查找范围。");
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } catch {
      if (searchEpoch.current === epoch) setSearchError("查找中断，请重试。");
    } finally {
      if (searchEpoch.current === epoch) setSearching(false);
    }
  };
  const viewport = useRef<HTMLDivElement>(null),
    surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = viewport.current!;
    const unbindCopy = bindPdfPreviewCopy(element);
    let previousWidth = element.clientWidth,
      previousHeight = element.clientHeight;
    const measure = () => {
      const painted = paintedPage.current;
      if (
        ready.current &&
        painted &&
        !restore.current &&
        !continuousHandle.current &&
        (previousWidth !== element.clientWidth ||
          previousHeight !== element.clientHeight)
      ) {
        const [x, y] = painted.view.convertToPdfPoint(
          lastScroll.current.left,
          lastScroll.current.top,
        );
        resizeAnchor.current = { page: painted.page, x, y };
      }
      previousWidth = element.clientWidth;
      previousHeight = element.clientHeight;
      setWidth(element.clientWidth);
      setHeight(element.clientHeight);
      setDensity(window.devicePixelRatio || 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    window.addEventListener("resize", measure);
    return () => {
      unbindCopy();
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const metadataSink = useRef(onMetadata);
  metadataSink.current = onMetadata;
  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    const searches = searchEpoch,
      timer = saveTimer,
      destinations = destinationRequest,
      pending = pendingDestination;
    let task: PdfLoadingTask | undefined;
    stopLoading.current = () => {
      active = false;
      metadataSink.current?.(null);
      abort.abort();
      searches.current++;
      destinations.current++;
      pending.current = null;
      void task?.destroy().catch(() => {});
      setDoc(null);
      setBusy(false);
      setError("已中断加载，请重新打开文件重试。");
    };
    // WKWebView's custom tauri: origin can return status 0 for blob URL reads.
    // Feed bytes directly, as the main reader does, instead of issuing a request.
    void (async () => {
      // Preserve existing fingerprints for files inside the former limit.
      const data =
        blob.size <= 32 * 1024 * 1024
          ? new Uint8Array(await blob.arrayBuffer())
          : undefined;
      abort.signal.throwIfAborted();
      const contentFingerprint = data
        ? Array.from(
            new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
            (value) => value.toString(16).padStart(2, "0"),
          ).join("")
        : await fingerprintReadingFile(blob, abort.signal);
      if (!active) return;
      task = openReaderPdf(data ? { data } : {
        range: new PdfBlobRange(blob, (cause) => {
          if (!active) return;
          metadataSink.current?.(null);
          setError(String(cause));
          setBusy(false);
          void task?.destroy().catch(() => {});
        }),
        rangeChunkSize: 256 * 1024,
        disableStream: true,
        disableAutoFetch: true,
      }, () => {
        if (active) {
          metadataSink.current?.(null);
          setError("此 PDF 需要密码，请使用系统应用打开。");
          setBusy(false);
        }
        void task?.destroy().catch(() => {});
      });
      const value = await task.promise;
      if (active) {
        fingerprint.current = contentFingerprint;
        const saved = readReaderPreviewState(
          live.current.settings,
          live.current.identity,
          fingerprint.current,
        );
        restore.current = saved;
        setZoom(saved.zoom);
        setPage(Math.min(value.numPages, saved.page));
        setDoc(value);
        metadataSink.current?.(() => pdfMetadataRows(value));
        void value
          .getPageLabels()
          .then((labels) => {
            if (
              active &&
              labels?.some((label, index) => label !== String(index + 1))
            )
              setPageLabels(labels);
          })
          .catch(() => {});
        void value
          .getOutline()
          .then((items) => {
            if (!active) return;
            const flat: Array<{ title: string; dest: unknown; depth: number }> =
              [];
            const visit = (nodes: NonNullable<typeof items>, depth: number) => {
              for (const node of nodes) {
                if (flat.length >= 1000 || depth > 12) break;
                flat.push({ title: node.title, dest: node.dest, depth });
                visit(node.items, depth + 1);
              }
            };
            visit(items ?? [], 0);
            setOutline(flat);
          })
          .catch(() => {});
      }
    })().catch((cause) => {
      if (active) {
        metadataSink.current?.(null);
        setError((previous) => previous || String(cause));
        setBusy(false);
      }
    });
    return () => {
      destinations.current++;
      pending.current = null;
      clearTimeout(timer.current);
      persistRef.current();
      searches.current++;
      active = false;
      abort.abort();
      void task?.destroy().catch(() => {});
    };
  }, [blob]);
  useEffect(() => {
    if (!doc || !width || reading.extras.continuous || contentWidth === undefined) return;
    const box = surface.current!;
    let live = true;
    let cancel = () => {};
    ready.current = false;
    setBusy(true);
    setError("");
    void (async () => {
      const pdfPage = await doc.getPage(page);
      if (!live) return;
      const base = pdfPage.getViewport({
        scale: 1,
        rotation: (pdfPage.rotate + reading.extras.rotation) % 360,
      });
      const scale =
        reading.extras.lockedWidthRatio !== null
          ? lockedPdfScale(reading.extras.lockedWidthRatio, width, base.width)
          : reading.extras.fitPage
            ? Math.min(
                Math.max(100, width - 24) / base.width,
                Math.max(100, height - 24) / base.height,
              )
            : contentWidth
              ? Math.max(100, width - 24) / (base.width * (contentWidth.right - contentWidth.left))
              : zoom || Math.max(100, width - 24) / base.width;
      const view = pdfPage.getViewport({
        scale,
        rotation: (pdfPage.rotate + reading.extras.rotation) % 360,
      });
      // CSS dimensions describe zoom; bitmap dimensions independently follow
      // screen density so Retina displays do not stretch a 1x image.
      const outputScale = Math.min(
        Math.max(1, density),
        2.5,
        Math.sqrt(12_000_000 / Math.max(1, view.width * view.height)),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(view.width * outputScale));
      canvas.height = Math.max(1, Math.floor(view.height * outputScale));
      canvas.style.width = `${view.width}px`;
      canvas.style.height = `${view.height}px`;
      const text = document.createElement("div");
      text.className = "textLayer";
      box.replaceChildren(canvas, text);
      box.style.width = `${view.width}px`;
      box.style.height = `${view.height}px`;
      box.style.setProperty("--scale-factor", String(scale));
      box.style.setProperty("--total-scale-factor", String(scale));
      const content = await pdfPage.getTextContent();
      if (!live) return;
      const render = pdfPage.render({
        canvasContext: canvas.getContext("2d")!,
        viewport: view,
        transform:
          outputScale === 1
            ? undefined
            : [outputScale, 0, 0, outputScale, 0, 0],
      });
      const layer = new TextLayer({
        textContentSource: content,
        container: text,
        viewport: view,
      });
      cancel = () => {
        render.cancel();
        layer.cancel();
      };
      await render.promise;
      if (!live) {
        layer.cancel();
        return;
      }
      await layer.render();
      if (!live) return;
      alignPdfTextVariants(pdfPage, content, text);
      const annotations = await pdfPage.getAnnotations();
      if (!live) return;
      for (const annotation of annotations) {
        if (
          annotation.subtype !== "Link" ||
          !annotation.dest ||
          !annotation.rect
        )
          continue;
        const rect = view.convertToViewportRectangle(annotation.rect);
        const link = document.createElement("a");
        link.href = "#";
        link.className = "reader-pdf-internal-link";
        link.setAttribute("aria-label", "跳转到 PDF 内部链接");
        Object.assign(link.style, {
          left: `${Math.min(rect[0], rect[2])}px`,
          top: `${Math.min(rect[1], rect[3])}px`,
          width: `${Math.abs(rect[2] - rect[0])}px`,
          height: `${Math.abs(rect[3] - rect[1])}px`,
        });
        link.onclick = (event) => {
          event.preventDefault();
          if (live) followDestination(annotation.dest, "此链接位置无法跳转。");
        };
        box.append(link);
      }
      if (live) {
        textView.current = {
          page,
          divs: layer.textDivs.filter(div => div.textContent),
          items: content.items.flatMap(item => "str" in item && item.str ? [item.str] : []),
        };
        setTextRevision((value) => value + 1);
        requestAnimationFrame(() => {
          if (!live || !viewport.current) return;
          const saved = restore.current;
          restore.current = null;
          const destination = pendingDestination.current;
          const anchor = resizeAnchor.current;
          resizeAnchor.current = null;
          paintedPage.current = { page, view };
          if (destination?.page === page) {
            pendingDestination.current = null;
            revealDestination(view, destination.value);
          } else if (saved) {
            viewport.current.scrollTop = saved.top;
            viewport.current.scrollLeft = saved.left;
          } else if (anchor?.page === page) {
            const [left, top] = view.convertToViewportPoint(anchor.x, anchor.y);
            viewport.current.scrollTo(left, top);
          }
          if (contentWidth && !destination) {
            viewport.current.scrollLeft = 12 + view.width * (contentWidth.left + contentWidth.right) / 2 - width / 2;
          }
          lastScroll.current = {
            left: viewport.current.scrollLeft,
            top: viewport.current.scrollTop,
          };
          ready.current = true;
          setBusy(false);
        });
      }
    })().catch((cause) => {
      if (live) {
        setError(String(cause));
        setBusy(false);
      }
    });
    return () => {
      live = false;
      cancel();
      textView.current = null;
      box.replaceChildren();
    };
  }, [
    doc,
    page,
    width,
    height,
    followDestination,
    zoom,
    density,
    reading.extras.continuous,
    reading.extras.rotation,
    reading.extras.fitPage,
    reading.extras.lockedWidthRatio,
    contentWidth,
  ]);
  useEffect(() => {
    if (reading.extras.continuous && continuousHandle.current) {
      const selected = results[activeHit];
      continuousHandle.current.highlight(
        selected?.page === page ? query.trim() : "",
        results.slice(0, activeHit).filter((item) => item.page === page).length,
        searchOptions,
      );
      return;
    }
    const rendered = textView.current,
      selected = results[activeHit];
    if (!rendered || rendered.page !== page) return;
    let offset = 0,
      target: HTMLElement | null = null;
    rendered.items.forEach((text, index) => {
      const div = rendered.divs[index];
      if (!div) {
        offset += text.length + 1;
        return;
      }
      div.textContent = text;
      if (selected?.page === page) {
        const from = Math.max(0, selected.from - offset),
          to = Math.min(text.length, selected.to - offset);
        if (from < to) {
          const mark = document.createElement("mark");
          mark.className = "file-browser-pdf-match";
          mark.textContent = text.slice(from, to);
          div.replaceChildren(
            document.createTextNode(text.slice(0, from)),
            mark,
            document.createTextNode(text.slice(to)),
          );
          target ??= mark;
        }
      }
      offset += text.length + 1;
    });
    const reveal = target as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      if (reveal?.isConnected && ready.current)
        reveal.scrollIntoView({ block: "center", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    activeHit,
    results,
    page,
    textRevision,
    reading.extras.continuous,
    query,
    searchOptions,
  ]);
  const hit = (delta: number) => {
    if (!results.length) return;
    const index =
      activeHit < 0
        ? delta > 0
          ? 0
          : results.length - 1
        : (activeHit + delta + results.length) % results.length;
    setActiveHit(index);
    setTextRevision((value) => value + 1);
    jump(results[index].page);
  };
  const outlineEntries = useMemo(
    () =>
      doc
        ? outline.map((item) => ({
            label: item.title,
            depth: item.depth,
            navigate: item.dest
              ? () => followDestination(item.dest, "此目录位置无法跳转。")
              : undefined,
          }))
        : [],
    [doc, followDestination, outline],
  );
  const pageLabel = (number: number) =>
    pageLabels[number - 1] || String(number);
  const submitPageLabel = () => {
    if (!doc || pageDraft === null) return;
    const result = resolvePdfPage(pageDraft, pageLabels, doc.numPages);
    setPageDraft(null);
    if (typeof result === "number") {
      setNotice("");
      jump(result);
    } else
      setNotice(
        result === "ambiguous"
          ? "页码标签重复，可输入 # 加实际页序。"
          : "未找到此页码，可输入 # 加实际页序。",
      );
  };
  const { previous: previousPage, next: nextPage } = pdfSpreadRange(
    page, doc?.numPages ?? 1, reading.extras.continuous ? reading.extras.spread : "none",
  );
  const changeLayout = (continuous: boolean, spread: PdfSpread = reading.extras.spread) => {
    if (reading.extras.continuous !== continuous) {
      const point = continuousHandle.current?.location() ?? {
        page, top: viewport.current?.scrollTop ?? 0, left: viewport.current?.scrollLeft ?? 0,
      };
      restore.current = { top: Math.max(0, point.top), left: point.left };
      ready.current = false;
      setBusy(true);
      setPage(point.page);
    }
    reading.update({ continuous, spread });
  };
  const selectZoom = (value: string) => {
    if (value === "fit-page") {
      reading.update({ fitPage: true, fitContent: false, lockedWidthRatio: null });
      return;
    }
    reading.update({ fitPage: false, fitContent: value === "fit-content", lockedWidthRatio: null });
    persist();
    restore.current = {
      top: viewport.current?.scrollTop ?? 0,
      left: viewport.current?.scrollLeft ?? 0,
    };
    setZoom(value === "fit-content" ? 0 : Number(value));
  };
  const zoomValue =
    reading.extras.lockedWidthRatio !== null
      ? "locked"
      : reading.extras.fitPage
        ? "fit-page"
        : reading.extras.fitContent ? "fit-content" : zoom;
  const effectiveZoom =
    zoomValue === zoom && zoom > 0
      ? zoom
      : (continuousHandle.current?.scale() ??
        paintedPage.current?.view.scale ??
        1);
  const lowerZoom = [...zoomChoices]
    .reverse()
    .find((size) => size < effectiveZoom - 0.01);
  const higherZoom = zoomChoices.find((size) => size > effectiveZoom + 0.01);
  const hand = usePdfHand(reading.extras.continuous);
  return (
    <div
      className="file-browser-pdf-preview"
      {...hand.handlers}
      onKeyDown={(event) => {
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
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "g"
        ) {
          event.preventDefault();
          event.stopPropagation();
          showTools?.();
          requestAnimationFrame(() => {
            pageInput.current?.focus();
            pageInput.current?.select();
          });
          return;
        }
        if (event.key === "F3") {
          event.preventDefault();
          hit(event.shiftKey ? -1 : 1);
          return;
        }
        if (event.key === "Escape" && panels.panel && !toolsHidden) {
          event.preventDefault();
          event.stopPropagation();
          panels.change(null);
          return;
        }
        if ((event.target as HTMLElement).closest("input,select,textarea"))
          return;
        if (event.key === "PageDown") {
          event.preventDefault();
          jump(nextPage);
        }
        if (event.key === "PageUp") {
          event.preventDefault();
          jump(previousPage);
        }
      }}
    >
      <FileBrowserReaderChrome
        format="PDF"
        header={header}
        citation={doc ? readerCitation(header.filename, { format: "PDF", page, label: pageLabels[page - 1] }) : undefined}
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
              aria-label="PDF 上一页"
              disabled={!doc || previousPage < 1}
              onClick={() => jump(previousPage)}
            >
              <ToolbarIcon name="chevronLeft" />
            </button>
            <label>
              页{" "}
              {pageLabels.length > 0 ? (
                <input
                  ref={pageInput}
                  aria-label="PDF 页码"
                  type="text"
                  className="reader-pdf-page-label"
                  title="输入页码标签，或用 # 加实际页序"
                  value={pageDraft ?? pageLabel(page)}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => setPageDraft(event.target.value)}
                  onBlur={submitPageLabel}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      submitPageLabel();
                    }
                    if (event.key === "Escape" && pageDraft !== null) {
                      event.preventDefault();
                      event.stopPropagation();
                      setPageDraft(null);
                    }
                  }}
                />
              ) : (
                <input
                  ref={pageInput}
                  aria-label="PDF 页码"
                  type="number"
                  min={1}
                  max={doc?.numPages ?? 1}
                  value={page}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (
                      doc &&
                      Number.isInteger(value) &&
                      value >= 1 &&
                      value <= doc.numPages
                    )
                      jump(value);
                  }}
                />
              )}
            </label>
            <span aria-label={pageLabels.length ? "PDF 实际页序" : undefined}>
              {pageLabels.length ? ` #${page}` : ""} / {doc?.numPages ?? "…"}
            </span>
            <button
              type="button"
              className="btn-icon"
              aria-label="PDF 下一页"
              disabled={!doc || nextPage > doc.numPages}
              onClick={() => jump(nextPage)}
            >
              <ToolbarIcon name="chevronRight" />
            </button>
          </div>
        }
        sizing={
          <>
            <FileBrowserReaderSizeControls
              label="PDF 缩放"
              value={zoomValue}
              onChange={selectZoom}
              disabled={!doc}
              decrementLabel="缩小 PDF"
              incrementLabel="放大 PDF"
              decrease={
                lowerZoom === undefined
                  ? undefined
                  : () => selectZoom(String(lowerZoom))
              }
              increase={
                higherZoom === undefined
                  ? undefined
                  : () => selectZoom(String(higherZoom))
              }
            >
              <option value="fit-page">适应整页</option>
              <option value={0}>适应宽度</option>
              <option value="fit-content">适应内容宽度</option>
              {reading.extras.lockedWidthRatio !== null && (
                <option value="locked" disabled>
                  已锁定宽度
                </option>
              )}
              {zoomChoices.map((value) => (
                <option key={value} value={value}>
                  {value * 100}%
                </option>
              ))}
            </FileBrowserReaderSizeControls>
            <button
              type="button"
              className="btn-icon"
              disabled={!doc}
              aria-label="PDF 抓手"
              title={hand.active ? "抓手平移 · 切换回文字选择" : "抓手平移 · 在正文中按住空格可临时使用"}
              aria-pressed={hand.active}
              onClick={hand.toggle}
            >
              <ToolbarIcon name="hand" />
            </button>
            <button
              type="button"
              className="btn-icon"
              disabled={!doc}
              aria-label="PDF 适应整页"
              title="PDF 适应整页"
              aria-pressed={reading.extras.fitPage}
              onClick={() =>
                reading.update({
                  fitPage: !reading.extras.fitPage,
                  fitContent: false,
                  lockedWidthRatio: null,
                })
              }
            >
              <ToolbarIcon name="expand" />
            </button>
            <button
              type="button"
              className="btn-icon file-browser-pdf-mode"
              disabled={!doc || busy}
              aria-label="PDF 连续滚动"
              title={
                reading.extras.continuous
                  ? "连续竖向滚动 · 切换到逐页浏览"
                  : "逐页浏览 · 切换到连续竖向滚动"
              }
              aria-pressed={reading.extras.continuous}
              onClick={() => changeLayout(!reading.extras.continuous)}
            >
              <ToolbarIcon name="sortSource" />
            </button>
          </>
        }
        settings={
          <>
            <div className="reader-pdf-options">
              <label className="reader-layout-choice">页面布局
                <select aria-label="PDF 页面布局" disabled={!doc || busy} value={reading.extras.continuous ? reading.extras.spread : "single"}
                  onChange={event => event.target.value === "single" ? changeLayout(false) : changeLayout(true, pdfSpread(event.target.value))}>
                  <option value="single">逐页</option>
                  <option value="none">连续单列</option>
                  <option value="facing" disabled={!doc || doc.numPages < 2}>连续双页</option>
                  <option value="cover" disabled={!doc || doc.numPages < 2}>双页 · 封面独立</option>
                </select>
              </label>
              <button
                type="button"
                className="btn-icon"
                disabled={!doc}
                aria-label="PDF 旋转"
                title="顺时针旋转90度，仅影响查看"
                onClick={() =>
                  reading.update({
                    rotation: (reading.extras.rotation + 90) % 360,
                  })
                }
              >
                <ToolbarIcon name="rotate" />
              </button>
              <button
                type="button"
                className="btn-icon"
                aria-label="锁定 PDF 阅读宽度"
                aria-pressed={reading.extras.lockedWidthRatio !== null}
                title={
                  reading.extras.lockedWidthRatio === null
                    ? "锁定当前页面占阅读区的宽度"
                    : "解锁 PDF 阅读宽度"
                }
                disabled={!doc || busy}
                onClick={() => {
                  if (reading.extras.lockedWidthRatio !== null) {
                    reading.update({ lockedWidthRatio: null });
                    return;
                  }
                  const ratio =
                    continuousHandle.current?.widthRatio() ??
                    (surface.current
                      ? surface.current.getBoundingClientRect().width /
                        Math.max(160, width - 24)
                      : null);
                  if (ratio)
                    reading.update({
                      fitPage: false,
                      fitContent: false,
                      lockedWidthRatio: normalizePdfWidth(ratio),
                    });
                }}
              >
                <ToolbarIcon name="lock" />
              </button>
            </div>
          </>
        }
        outlineActions={
          outline.length > 0 && (
            <div
              className="file-browser-reader-outline-views"
              role="group"
              aria-label="PDF 导航视图"
            >
              <button
                type="button"
                className="btn-icon"
                aria-label="目录"
                title="目录"
                aria-pressed={!thumbnails}
                onClick={() => setThumbnails(false)}
              >
                <ToolbarIcon name="listChars" />
              </button>
              <button
                type="button"
                className="btn-icon"
                aria-label="PDF 缩略图"
                title="缩略图"
                aria-pressed={thumbnails}
                onClick={() => setThumbnails(true)}
              >
                <ToolbarIcon name="fileStack" />
              </button>
            </div>
          )
        }
        outline={
          doc
            ? (close, visible) =>
                thumbnails || !outline.length ? (
                  visible && (
                    <FileBrowserPdfThumbnails
                      doc={doc}
                      current={page}
                      labels={pageLabels}
                      onJump={(number) => {
                        jump(number);
                        close();
                      }}
                    />
                  )
                ) : (
                  <FileBrowserReaderOutline
                    format="PDF"
                    entries={outlineEntries}
                    onNavigate={close}
                  />
                )
            : undefined
        }
        search={
          <FileBrowserReaderSearch
            format="PDF"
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
            ready={Boolean(doc)}
            searching={searching}
            status={
              searching
                ? `已查找 ${searched}/${doc?.numPages} 页`
                : `${results.length} 处`
            }
            onFind={() => void find()}
            onStop={() => {
              searchEpoch.current++;
              setSearching(false);
            }}
            results={results.map(
              (item) => `第${pageLabel(item.page)}页 · ${item.snippet}`,
            )}
            activeHit={activeHit}
            onSelect={(index) => {
              setActiveHit(index);
              setTextRevision((value) => value + 1);
              jump(results[index]!.page);
            }}
            onStep={hit}
          />
        }
      >
        {searchError && <p role="status">{searchError}</p>}
        {notice && <p role="status">{notice}</p>}
        {busy && (
          <span role="status">
            正在渲染 PDF…{" "}
            <button type="button" onClick={() => stopLoading.current()}>
              中断加载
            </button>
          </span>
        )}
        {error && (
          <>
            <p role="status">无法预览此 PDF：{error}</p>
            {fallback}
          </>
        )}
        {reading.extras.continuous && doc && (
          <Suspense fallback={<p role="status">正在加载连续阅读…</p>}>
            <FileBrowserPdfContinuous
              doc={doc}
              page={page}
              zoom={zoom}
              rotation={reading.extras.rotation}
              contentWidth={contentWidth}
              spread={reading.extras.spread}
              fitPage={reading.extras.fitPage}
              lockedWidthRatio={reading.extras.lockedWidthRatio}
              initialLeft={restore.current?.left ?? 0}
              initialTop={restore.current?.top ?? 0}
              onPage={setPage}
              onReady={(value) => {
                if (!value && continuousHandle.current) {
                  const previous = continuousHandle.current.location();
                  lastScroll.current = {
                    top: previous.top,
                    left: previous.left,
                  };
                }
                continuousHandle.current = value;
                if (value) {
                  const destination = pendingDestination.current;
                  if (destination)
                    value.jumpDestination(destination.page, destination.value);
                  pendingDestination.current = null;
                  restore.current = null;
                  setBusy(false);
                }
                ready.current = Boolean(value);
              }}
              onTextReady={() => setTextRevision((value) => value + 1)}
              onLocation={(point) => {
                setPage(point.page);
                lastScroll.current = { top: point.top, left: point.left };
                clearTimeout(saveTimer.current);
                saveTimer.current = setTimeout(() => persistRef.current(), 250);
              }}
              onBeforeJump={reading.record}
            />
          </Suspense>
        )}
        <div
          style={reading.extras.continuous ? { display: "none" } : undefined}
          ref={viewport}
          className="file-browser-pdf-scroll"
          tabIndex={0}
          onScroll={() => {
            if (ready.current && viewport.current)
              lastScroll.current = {
                top: viewport.current.scrollTop,
                left: viewport.current.scrollLeft,
              };
            clearTimeout(saveTimer.current);
            saveTimer.current = setTimeout(() => persistRef.current(), 250);
          }}
          aria-label="PDF 内容"
        >
          <div ref={surface} className="file-browser-pdf-page" />
        </div>
      </FileBrowserReaderChrome>
    </div>
  );
}
