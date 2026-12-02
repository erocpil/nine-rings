import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { captureRenderedPreview, invalidatePreviewAnchors, restoreRenderedPreview } from "../lib/preview-scroll-position";
import { SourceNavigationDocument } from "../lib/markdown-source-navigation";
import type { PreviewScrollPosition } from "../lib/local-files/browser-preview";
import { DocumentImageLibraryContext, DocumentResourceContext } from "./DocumentResourceContext";
import { MarkdownSplitPreview } from "./MarkdownSplitPreview";
import { useLocalMarkdownImages } from "../hooks/useLocalMarkdownImages";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import { FileBrowserRenderedFind } from "./FileBrowserRenderedFind";
import type { PreviewFindInput } from "./FileBrowserPreviewFind";

export function FileBrowserPreviewMarkdown({ source, rootId, node, provider, autoFocus = false, position, onOpenLink, find, quickSourceLimit }: {
  source: string; rootId: string; node: string; provider: BrowserDirectoryProvider; autoFocus?: boolean; position?: PreviewScrollPosition;
  onOpenLink: (href: string) => void; find?: PreviewFindInput; quickSourceLimit?: number;
}) {
  const previewImage = useLocalMarkdownImages(provider, rootId, node);
  const revision = useMemo(() => SourceNavigationDocument.from(source, { ops: [] }), [source]);
  const restored = useRef(false);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const ready = useCallback((element: HTMLDivElement) => {
    setViewport(element);
    for (const item of element.querySelectorAll<HTMLElement>("[data-source-offset], [data-reading-text-start]")) {
      const sourceOffset = item.closest<HTMLElement>("[data-source-offset]")?.dataset.sourceOffset;
      item.dataset.previewSourceOffset = sourceOffset ?? (quickSourceLimit ? "0" : String(revision.offsetAt(Number(item.dataset.readingTextStart))));
    }
    invalidatePreviewAnchors(element);
    if (restored.current) return;
    if (position) restoreRenderedPreview(element, position, source.length);
    restored.current = true;
  }, [position, quickSourceLimit, revision, source.length]);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) host.current?.querySelector<HTMLElement>(".markdown-preview-scroll")?.focus({ preventScroll: true }); }, [autoFocus]);
  return <DocumentImageLibraryContext.Provider value={false}><DocumentResourceContext.Provider value={previewImage}><div ref={host} className="file-browser-markdown-preview" onScrollCapture={event => {
    const element = event.target as HTMLElement;
    if (restored.current && position && element.matches(".markdown-preview-scroll")) captureRenderedPreview(element, position, source.length);
  }} onClickCapture={event => {
    if (!(event.target instanceof Element) || event.target.closest(".document-image-actions")) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    const href = link?.getAttribute("href");
    if (href && !href.startsWith("#") && !/^(https?:|mailto:|tel:)/i.test(href)) {
      event.preventDefault(); event.stopPropagation(); onOpenLink(href);
    }
  }}>{find && <FileBrowserRenderedFind viewport={viewport} {...find} />}
    <MarkdownSplitPreview revision={revision} sourceEditor={null} enabled live={false} sync={false} onPreviewReady={ready} fontSize={16} highlightActiveLine={false} quickSourceLimit={quickSourceLimit}>{null}</MarkdownSplitPreview>
  </div></DocumentResourceContext.Provider></DocumentImageLibraryContext.Provider>;
}
