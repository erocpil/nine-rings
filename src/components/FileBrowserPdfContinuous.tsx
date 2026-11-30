import "pdfjs-dist";
import { useEffect, useRef } from "react";
import {
  EventBus,
  PDFViewer,
  PDFLinkService,
  ScrollMode,
} from "pdfjs-dist/web/pdf_viewer.mjs";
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
    const currentPage = () => viewer.getPageView(viewer.currentPageNumber - 1);
    const handle: ContinuousPdfHandle = {
      location: () => {
        const current = viewer.getPageView(viewer.currentPageNumber - 1)?.div;
        return {
          page: viewer.currentPageNumber,
          top: current ? root.scrollTop - current.offsetTop : 0,
          left: root.scrollLeft,
        };
      },
      highlight: (query, occurrence, options) => {
        root
          .querySelectorAll("mark.reader-pdf-found")
          .forEach((mark) =>
            mark.replaceWith(document.createTextNode(mark.textContent ?? "")),
          );
        const layer = viewer
          .getPageView(viewer.currentPageNumber - 1)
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
        viewer.scrollPageIntoView({ pageNumber: number });
        const current = viewer.getPageView(number - 1)?.div;
        if (current) root.scrollTop = current.offsetTop + top;
      },
      jumpDestination: (number, destination) => {
        const request = ++destinationRequest;
        const target = viewer.getPageView(number - 1);
        if (!target) return;
        const reveal = () => viewer.scrollPageIntoView({ pageNumber: number, destArray: destination, ignoreDestinationZoom: true });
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
        const width = currentPage()?.viewport.width;
        return width ? width / Math.max(160, root.clientWidth - 24) : null;
      },
      scale: () => viewer.currentScale,
    };
    const applyScale = () => {
      if (!active || !viewer.pagesCount) return;
      const value = live.current;
      const previous = viewer.currentScale;
      const point = handle.location();
      const pageWidth = currentPage()?.viewport.width;
      if (value.lockedWidthRatio !== null && pageWidth) {
        const scale = previous * lockedPdfScale(value.lockedWidthRatio, root.clientWidth, pageWidth);
        if (Math.abs(previous - scale) < .002) return;
        viewer.currentScale = scale;
      } else {
        viewer.currentScaleValue = value.fitPage ? "page-fit" : value.zoom ? String(value.zoom) : "page-width";
      }
      if (previous > 0 && Math.abs(viewer.currentScale - previous) >= .002) {
        const ratio = viewer.currentScale / previous;
        handle.jump(point.page, point.top * ratio);
        root.scrollLeft = point.left * ratio;
      }
    };
    const scheduleLockedScale = () => {
      if (live.current.lockedWidthRatio === null || frame) return;
      frame = requestAnimationFrame(() => { frame = 0; applyScale(); });
    };
    scaleView.current = () => {
      if (!active || !viewer.pagesCount) return;
      viewer.pagesRotation = live.current.rotation;
      applyScale();
    };
    bus.on("pagesinit", () => {
      if (!active) return;
      const value = live.current;
      viewer.pagesRotation = value.rotation;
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
    bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      if (active) { live.current.onPage(pageNumber); scheduleLockedScale(); }
    });
    bus.on("pagerendered", scheduleLockedScale);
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
      if ((event.target as Element)?.closest?.("a"))
        live.current.onBeforeJump();
    };
    const scroll = () => {
      if (active) live.current.onLocation(handle.location());
    };
    root.addEventListener("scroll", scroll);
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
      root.removeEventListener("click", click, true);
      viewer.setDocument(null as unknown as PDFDocumentProxy);
      links.setDocument(null);
    };
  }, [doc]);
  useEffect(() => {
    scaleView.current();
  }, [zoom, rotation, fitPage, lockedWidthRatio]);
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
