import "pdfjs-dist";
import { useEffect, useRef } from "react";
import {
  EventBus,
  PDFViewer,
  PDFLinkService,
  ScrollMode,
  SpreadMode,
} from "pdfjs-dist/web/pdf_viewer.mjs";
import type { PdfContentWidth } from "../lib/local-files/pdf-content-width";
import { pdfSpreadRange, pdfSpreadSize, type PdfSpread } from "../lib/local-files/pdf-spread";
import { browserPreviewMatches, type PreviewSearchOptions } from "../lib/local-files/browser-preview";
import { lockedPdfScale } from "../lib/reader-width";
import { alignPdfTextVariants, bindPdfPreviewCopy, pdfPreviewTextRuns } from "../lib/local-files/pdf-preview-selection";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
export interface ContinuousPdfHandle {
  location(): { page: number; top: number; left: number };
  jump(page: number, top?: number): void;
  jumpDestination(page: number, destination: unknown[]): void;
  scale(): number;
  widthRatio(): number | null;
  highlight(query: string, occurrence: number, options: PreviewSearchOptions): void;
}
export function FileBrowserPdfContinuous({
  doc,
  page,
  zoom,
  rotation,
  spread,
  contentWidth,
  fitPage,
  lockedWidthRatio,
  initialLeft,
  initialTop,
  onPage,
  onReady,
  onBeforeJump,
  onLocation,
  onTextReady,
}: {
  doc: PDFDocumentProxy;
  page: number;
  zoom: number;
  rotation: number;
  spread: PdfSpread;
  contentWidth: PdfContentWidth | null | undefined;
  fitPage: boolean;
  lockedWidthRatio: number | null;
  initialLeft: number;
  initialTop: number;
  onPage: (page: number) => void;
  onReady: (value: ContinuousPdfHandle | null) => void;
  onBeforeJump: () => void;
  onTextReady: () => void;
  onLocation: (location: { page: number; top: number; left: number }) => void;
}) {
  const container = useRef<HTMLDivElement>(null),
    scaleView = useRef<() => void>(() => {});
  const live = useRef({
    page,
    zoom,
    rotation,
    spread,
    contentWidth,
    fitPage,
    lockedWidthRatio,
    initialLeft,
    initialTop,
    onPage,
    onReady,
    onBeforeJump,
    onLocation,
    onTextReady,
  });
  live.current = {
    page,
    zoom,
    rotation,
    spread,
    contentWidth,
    fitPage,
    lockedWidthRatio,
    initialLeft,
    initialTop,
    onPage,
    onReady,
    onBeforeJump,
    onLocation,
    onTextReady,
  };
  useEffect(() => {
    const root = container.current!,
      bus = new EventBus(),
      links = new PDFLinkService({
        eventBus: bus,
        ignoreDestinationZoom: true,
      });
    links.externalLinkEnabled = false;
    const viewer = new PDFViewer({
      container: root,
      viewer: root.firstElementChild as HTMLDivElement,
      eventBus: bus,
      linkService: links,
      maxCanvasPixels: 12_000_000,
      annotationMode: 1,
      textLayerMode: 1,
    });
    viewer.scrollMode = ScrollMode.VERTICAL;
    links.setViewer(viewer);
    links.setDocument(doc);
    let active = true, frame = 0, destinationRequest = 0;
    const unbindCopy = bindPdfPreviewCopy(root);
    const textSources = new WeakMap<Element, Promise<TextContent>>();
    const layout = () => live.current.spread === "cover" ? SpreadMode.EVEN
      : live.current.spread === "facing" ? SpreadMode.ODD : SpreadMode.NONE;
    // PDF.js prefers the left page when both pages are equally visible.
    // Keep an explicit right-page target for bookmarks, search and reopening.
    let preferred = 0;
    const pageNumber = () => {
      if (preferred && live.current.spread !== "none") {
        const target = viewer.getPageView(preferred - 1)?.div;
        if (target && target.offsetTop < root.scrollTop + root.clientHeight &&
          target.offsetTop + target.offsetHeight > root.scrollTop &&
          target.offsetLeft < root.scrollLeft + root.clientWidth &&
          target.offsetLeft + target.offsetWidth > root.scrollLeft) return preferred;
      }
      return viewer.currentPageNumber;
    };
    const currentPage = () => viewer.getPageView(pageNumber() - 1);
    const currentSize = () => {
      const { first, last } = pdfSpreadRange(pageNumber(), viewer.pagesCount, live.current.spread);
      const left = viewer.getPageView(first - 1)?.viewport;
      if (!left || live.current.spread === "none") return left;
      return pdfSpreadSize(left, first !== last ? viewer.getPageView(last - 1)?.viewport : undefined);
    };
    let lastLocation = { page: live.current.page, top: live.current.initialTop, left: live.current.initialLeft };
    const handle: ContinuousPdfHandle = {
      location: () => {
        // A parent's passive cleanup can persist after React removes the
        // viewer. Detached pages report zero geometry and lose the right page.
        if (!root.isConnected || !root.clientWidth) return lastLocation;
        const current = currentPage()?.div;
        lastLocation = {
          page: pageNumber(),
          top: current ? root.scrollTop - current.offsetTop : 0,
          left: root.scrollLeft,
        };
        return lastLocation;
      },
      highlight: (query, occurrence, options) => {
        root
          .querySelectorAll("mark.reader-pdf-found")
          .forEach((mark) =>
            mark.replaceWith(document.createTextNode(mark.textContent ?? "")),
          );
        const layer = currentPage()
          ?.div.querySelector(".textLayer") as HTMLElement | undefined;
        if (!layer || !query) return;
        const spans = Array.from(pdfPreviewTextRuns(layer));
        const strings = spans.map(span => span.textContent ?? "");
        const match = browserPreviewMatches(strings.join(" "), query, options.matchCase, options.wholeWord).matches[occurrence];
        if (!match) return;
        let offset = 0, reveal: HTMLElement | null = null;
        spans.forEach((span, index) => {
          const text = strings[index]!;
          const from = Math.max(0, match.from - offset), to = Math.min(text.length, match.to - offset);
          offset += text.length + 1;
          if (from >= to) return;
          const mark = document.createElement("mark");
          mark.className = "reader-pdf-found";
          mark.textContent = text.slice(from, to);
          span.replaceChildren(document.createTextNode(text.slice(0, from)), mark, document.createTextNode(text.slice(to)));
          reveal ??= mark;
        });
        (reveal as HTMLElement | null)?.scrollIntoView({ block: "center", inline: "nearest" });
      },
      jump: (number, top = 0) => {
        destinationRequest++;
        preferred = number;
        viewer.scrollPageIntoView({ pageNumber: number });
        const current = viewer.getPageView(number - 1)?.div;
        if (current) root.scrollTop = current.offsetTop + top;
        handle.location();
        if (live.current.spread !== "none") live.current.onPage(number);
      },
      jumpDestination: (number, destination) => {
        const request = ++destinationRequest;
        const target = viewer.getPageView(number - 1);
        if (!target) return;
        const reveal = () => {
          preferred = number;
          viewer.scrollPageIntoView({ pageNumber: number, destArray: destination, ignoreDestinationZoom: true });
          if (live.current.spread !== "none") live.current.onPage(number);
        };
        if (target.pdfPage) reveal();
        else void doc.getPage(number).then(pdfPage => {
          if (!active || request !== destinationRequest) return;
          if (!target.pdfPage) target.setPdfPage(pdfPage);
          reveal();
        }).catch(() => {
          if (active && request === destinationRequest) handle.jump(number);
        });
      },
      widthRatio: () => {
        const width = currentSize()?.width;
        return width ? width / Math.max(160, root.clientWidth - 24) : null;
      },
      scale: () => viewer.currentScale,
    };
    const applyScale = (anchor?: ReturnType<ContinuousPdfHandle["location"]>, oldScale?: number) => {
      if (!active || !viewer.pagesCount) return;
      const value = live.current;
      const previous = oldScale ?? viewer.currentScale;
      const point = anchor ?? handle.location();
      const size = currentSize();
      const ink = value.contentWidth;
      const applies = ink && point.page >= ink.first && point.page <= ink.last;
      // While the next sample is pending, keep the current scale. A transient
      // fit-width between two samples would cause a second visible jump.
      if (!anchor && (ink === undefined || (ink && !applies))) return;
      if (size && value.lockedWidthRatio !== null) {
        const scale = viewer.currentScale * lockedPdfScale(value.lockedWidthRatio, root.clientWidth, size.width);
        if (Math.abs(viewer.currentScale - scale) >= .002) viewer.currentScale = scale;
      } else if (applies && size) {
        const full = ink.first === ink.last ? currentPage()?.viewport.width : size.width;
        if (!full) return;
        const scale = viewer.currentScale * Math.max(1, root.clientWidth - 48) / (full * (ink.right - ink.left));
        if (Math.abs(viewer.currentScale - scale) >= .002) viewer.currentScale = scale;
      } else if (size && value.spread !== "none" && (value.fitPage || !value.zoom)) {
        // The built-in page-width preset assumes identical paper sizes.
        const fitWidth = Math.max(1, root.clientWidth - 48) / size.width;
        const fitHeight = Math.max(1, root.clientHeight - 24) / size.height;
        const scale = viewer.currentScale * (value.fitPage ? Math.min(fitWidth, fitHeight) : fitWidth);
        if (Math.abs(viewer.currentScale - scale) >= .002) viewer.currentScale = scale;
      } else {
        viewer.currentScaleValue = value.fitPage ? "page-fit" : value.zoom ? String(value.zoom) : "page-width";
      }
      if (previous > 0 && (anchor || Math.abs(viewer.currentScale - previous) >= .002)) {
        const ratio = viewer.currentScale / previous;
        handle.jump(point.page, point.top * ratio);
        root.scrollLeft = point.left * ratio;
      }
      if (applies) {
        const start = viewer.getPageView(ink.first - 1)?.div;
        const end = viewer.getPageView(ink.last - 1)?.div;
        if (!start || !end) return;
        const left = start.offsetLeft + start.clientLeft;
        const full = end.offsetLeft + end.clientLeft + end.clientWidth - left;
        root.scrollLeft = left + full * (ink.left + ink.right) / 2 - root.clientWidth / 2;
      }
    };
    const scheduleScale = () => {
      const value = live.current;
      if (!active || frame || (value.lockedWidthRatio === null && !value.contentWidth &&
        (value.spread === "none" || (value.zoom && !value.fitPage)))) return;
      frame = requestAnimationFrame(() => { frame = 0; applyScale(); });
    };
    scaleView.current = () => {
      if (!active || !viewer.pagesCount) return;
      const changed = viewer.spreadMode !== layout();
      const point = changed ? { ...handle.location(), page: live.current.page } : undefined;
      const previous = viewer.currentScale;
      viewer.pagesRotation = live.current.rotation;
      if (changed) {
        viewer.spreadMode = layout();
        handle.jump(live.current.page);
      }
      applyScale(point, previous);
    };
    bus.on("pagesinit", () => {
      if (!active) return;
      const value = live.current;
      viewer.pagesRotation = value.rotation;
      viewer.spreadMode = layout();
      viewer.currentScaleValue = value.fitPage
        ? "page-fit"
        : value.zoom
          ? String(value.zoom)
          : "page-width";
      handle.jump(value.page, value.initialTop);
      applyScale();
      root.scrollLeft = value.initialLeft;
      live.current.onReady(handle);
    });
    bus.on("pagechanging", () => {
      if (active) { live.current.onPage(pageNumber()); scheduleScale(); }
    });
    bus.on("pagerendered", scheduleScale);
    bus.on("textlayerrendered", ({ pageNumber }: { pageNumber: number }) => {
      if (!active) return;
      live.current.onTextReady();
      const page = viewer.getPageView(pageNumber - 1);
      const pdfPage: PDFPageProxy | undefined = page?.pdfPage;
      const layer: Element | null | undefined = page?.div.querySelector(".textLayer");
      if (!pdfPage || !layer) return;
      const text = textSources.get(layer) ?? pdfPage.getTextContent({
        includeMarkedContent: true,
        disableNormalization: true,
      });
      textSources.set(layer, text);
      void text.then(content => {
        if (active && layer.isConnected) {
          alignPdfTextVariants(pdfPage, content, layer);
        }
      }).catch(() => { textSources.delete(layer); });
    });
    const click = (event: MouseEvent) => {
      const target = event.target as Element;
      if (target?.closest?.("a")) {
        live.current.onBeforeJump();
        preferred = 0;
      } else if (live.current.spread !== "none") {
        const selected = Number(target?.closest?.(".page")?.getAttribute("data-page-number"));
        if (selected > 0) {
          preferred = selected;
          live.current.onPage(selected);
        }
      }
    };
    const releaseTarget = () => { preferred = 0; };
    const scroll = () => {
      if (active) live.current.onLocation(handle.location());
    };
    root.addEventListener("scroll", scroll);
    root.addEventListener("wheel", releaseTarget, { passive: true });
    root.addEventListener("touchstart", releaseTarget, { passive: true });
    const observer = new ResizeObserver(() => {
      if (!active || !viewer.pagesCount) return;
      const value = live.current;
      if (!value.zoom || value.fitPage || value.lockedWidthRatio !== null) applyScale();
      viewer.update();
    });
    observer.observe(root);
    root.addEventListener("click", click, true);
    viewer.setDocument(doc);
    return () => {
      active = false;
      unbindCopy();
      cancelAnimationFrame(frame);
      scaleView.current = () => {};
      live.current.onReady(null);
      observer.disconnect();
      root.removeEventListener("scroll", scroll);
      root.removeEventListener("wheel", releaseTarget);
      root.removeEventListener("touchstart", releaseTarget);
      root.removeEventListener("click", click, true);
      viewer.setDocument(null as unknown as PDFDocumentProxy);
      links.setDocument(null);
    };
  }, [doc]);
  useEffect(() => {
    scaleView.current();
  }, [zoom, rotation, spread, contentWidth, fitPage, lockedWidthRatio]);
  return (
    <div className="reader-pdf-continuous">
      <div
        ref={container}
        className="reader-pdf-continuous-scroll"
        tabIndex={0}
        aria-label="PDF 连续内容"
      >
        <div className="pdfViewer" />
      </div>
    </div>
  );
}
