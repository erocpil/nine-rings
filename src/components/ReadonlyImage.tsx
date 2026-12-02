import { DocumentImageLibraryContext } from "./DocumentResourceContext";
import { DocumentImageActions, useDocumentImageViewer } from "./DocumentImageActions";
import { useContext, useRef } from "react";
import { useDocumentImage } from "../hooks/useDocumentImage";
import { useNearViewport } from "../hooks/useNearViewport";
import { useCompactImage } from "../hooks/useCompactImage";
import { imageDimensionPixels } from "../lib/markdown-image-dimensions";

export function ReadonlyImage({
  src,
  alt,
  title,
  width,
  height,
}: {
  src: string;
  alt?: string;
  title?: string;
  width?: string | null;
  height?: number | null;
}) {
  const showImage = useDocumentImageViewer();
  const allowLibrary = useContext(DocumentImageLibraryContext);
  const host = useRef<HTMLSpanElement>(null);
  const near = useNearViewport(host);
  const resolved = useDocumentImage(src, near);
  const imageRef = useRef<HTMLImageElement>(null);
  const compact = useCompactImage(imageRef, resolved, Boolean(resolved));
  return (
    <span ref={host} className="document-image-view-host" data-image-compact={compact || undefined}>
      {resolved ? (
        <img
          ref={imageRef}
          src={resolved}
          alt={alt ?? ""}
          title={title}
          loading="lazy"
          decoding="async"
          draggable={false}
          style={{ maxWidth: "100%", width: width || undefined, height: imageDimensionPixels(height) }}
        />
      ) : (
        <span>{alt || "图片"}</span>
      )}
      {resolved && <DocumentImageActions image={imageRef} onView={showImage ? () => {
        showImage({ src: allowLibrary && src.startsWith("nr-image://") ? src : resolved, name: alt || title || "文档图片" });
      } : undefined} />}
    </span>
  );
}
