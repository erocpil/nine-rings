import { DocumentResourceContext } from "./DocumentResourceContext";
import { requestImageView } from "../lib/image-library/viewer-request";
import { workspacePanels } from "../lib/plugin-system/panel-registry";
import { ToolbarIcon } from "./ToolbarIcon";
import { useContext, useRef, useSyncExternalStore } from "react";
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
  const resolveResource = useContext(DocumentResourceContext);
  const imagePanels = useSyncExternalStore(workspacePanels.subscribe, workspacePanels.getSnapshot);
  const host = useRef<HTMLSpanElement>(null);
  const near = useNearViewport(host);
  const resolved = useDocumentImage(src, near);
  const imageRef = useRef<HTMLImageElement>(null);
  const compact = useCompactImage(imageRef, resolved, imagePanels.length > 0);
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
          style={{ maxWidth: "100%", width: width || undefined, height: imageDimensionPixels(height) }}
        />
      ) : (
        <span>{alt || "图片"}</span>
      )}
      {resolved && imagePanels.length > 0 && <button type="button" className="btn-icon document-image-view-button" aria-label="查看图片" title="查看图片" onClick={event => {event.preventDefault();event.stopPropagation();requestImageView({src:resolveResource && !src.startsWith("nr-image://") ? resolved : src,name:alt||title||"文档图片"});}}><ToolbarIcon name="image" /></button>}
    </span>
  );
}
