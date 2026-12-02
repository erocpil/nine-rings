import { useContext, useSyncExternalStore, type RefObject } from "react";
import { DocumentImageViewerContext } from "./DocumentResourceContext";
import { requestImageView } from "../lib/image-library/viewer-request";
import { workspacePanels } from "../lib/plugin-system/panel-registry";
import { useTransientMessage } from "../hooks/useTransientMessage";
import { copyImageToClipboard } from "../lib/image-library/clipboard-image";
import { ToolbarIcon } from "./ToolbarIcon";

export function useDocumentImageViewer() {
  const open = useContext(DocumentImageViewerContext);
  const panels = useSyncExternalStore(workspacePanels.subscribe, workspacePanels.getSnapshot);
  return open ?? (panels.some(panel => panel.id === "images") ? requestImageView : null);
}

export function DocumentImageActions({ image, onView }: {
  image: RefObject<HTMLImageElement>;
  onView?: () => void;
}) {
  const { message, showMessage } = useTransientMessage();
  return <span className="document-image-actions" contentEditable={false} onPointerDown={event => {
    if (event.button === 0) event.preventDefault();
    event.stopPropagation();
  }}>
    {onView && <button type="button" className="btn-icon document-image-view-button" aria-label="查看图片" title="查看图片"
      onClick={event => { event.preventDefault(); event.stopPropagation(); onView(); }}>
      <ToolbarIcon name="image" />
    </button>}
    <button type="button" className="btn-icon" aria-label="复制图片" title="复制图片"
      onClick={event => {
        event.preventDefault(); event.stopPropagation();
        void copyImageToClipboard(image.current).then(
          () => showMessage("已复制图片"),
          (error: Error) => showMessage(error.message),
        );
      }}><ToolbarIcon name="copy" /></button>
    {message && <span className="document-image-copy-status" role="status">{message}</span>}
  </span>;
}
