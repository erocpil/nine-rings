import { localImageBlob } from "../lib/local-files/image-object-url";
import { useLayoutEffect, useMemo } from "react";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import { isDirectMarkdownImageSource, releaseBrowserPreview } from "../lib/local-files/browser-preview";
import { localMarkdownImageNode } from "../lib/local-files/markdown-images";

/** The displayed document owns the reads. Export also reuses this resolver, so
 * results are returned as Blobs that survive tab switches instead of display
 * object URLs that activate() would revoke. */
export function useLocalMarkdownImages(provider: BrowserDirectoryProvider, rootId: string, node?: string, reload?: number) {
  const scope = useMemo(() => {
    const pending = new Map<string, Promise<string | Blob>>();
    return {
      activate() {
        return () => { pending.clear(); };
      },
      async resolve(src: string) {
        if (isDirectMarkdownImageSource(src)) return null;
        if (!node) return "";
        const target = localMarkdownImageNode(node, src);
        if (!target) return "";
        const cached = pending.get(target);
        if (cached) return cached;
        // One-shot preview: do not tie the native read to the display abort
        // controller, or export would lose images when the tab stops being active.
        const request = provider.preview(rootId, target, new AbortController().signal).then(async preview => {
          if (preview.kind !== "image") {
            releaseBrowserPreview(preview);
            return "";
          }
          try {
            let blob = localImageBlob(preview.value) ?? null;
            if (!blob) {
              const response = await fetch(preview.value);
              blob = response.ok ? await response.blob() : null;
            }
            return blob?.type.startsWith("image/") ? blob : "";
          } finally {
            releaseBrowserPreview(preview);
          }
        }, () => "");
        pending.set(target, request);
        void request.finally(() => { if (pending.get(target) === request) pending.delete(target); });
        return request;
      },
    };
  // A disk reload gets a new reader identity even when the path is unchanged.
  // Consumers discard their previous resolved image when that identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, rootId, node, reload]);
  useLayoutEffect(() => scope.activate(), [scope]);
  return scope.resolve;
}
