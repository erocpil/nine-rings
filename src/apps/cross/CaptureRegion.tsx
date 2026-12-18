import { useLayoutEffect, useRef, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";

type Point = { x: number; y: number };

/** Windows captures a virtual desktop, then crops in memory at the original
 * pixel density. Only the resulting PNG is sent to the destination. */
export function CaptureRegion({ image, finish }: { image: Blob; finish: (result?: Blob) => void }) {
  const [url, setUrl] = useState("");
  const start = useRef<Point & { pointer: number }>();
  const phase = useRef<"select" | "encoding" | "closed">("select");
  const close = (result?: Blob) => {
    if (phase.current === "closed") return;
    phase.current = "closed";
    finish(result);
  };
  const [selection, setSelection] = useState<{ left: number; top: number; width: number; height: number }>();
  useLayoutEffect(() => {
    phase.current = "select";
    const src = URL.createObjectURL(image);
    setUrl(src);
    return () => {
      phase.current = "closed";
      URL.revokeObjectURL(src);
    };
  }, [image]);
  const drag = (event: React.PointerEvent<HTMLImageElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
    const from = start.current;
    if (!from || from.pointer !== event.pointerId) return;
    const box = { left: Math.min(point.x, from.x), top: Math.min(point.y, from.y), width: Math.abs(point.x - from.x), height: Math.abs(point.y - from.y) };
    setSelection(box);
    return box;
  };
  return <WorkspaceDialog title="拖动选择截屏区域" className="cross-region" onClose={() => close()}>
    <div className="cross-region-image">
      {url && <img alt="桌面预览" src={url} draggable={false} onError={() => close()} onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || phase.current !== "select" || start.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        start.current = { pointer: event.pointerId, x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
        setSelection(undefined);
      }} onPointerMove={drag} onLostPointerCapture={event => {
          if (start.current?.pointer === event.pointerId) {
            start.current = undefined;
            setSelection(undefined);
          }
        }}
        onPointerUp={event => {
          const box = drag(event);
          if (!box) return;
          start.current = undefined;
          const img = event.currentTarget;
          // Round endpoints in the original virtual desktop, even when the
          // preview is scaled or the pointer is dragged beyond the image.
          const left = Math.round(box.left * img.naturalWidth);
          const top = Math.round(box.top * img.naturalHeight);
          const width = Math.round((box.left + box.width) * img.naturalWidth) - left;
          const height = Math.round((box.top + box.height) * img.naturalHeight) - top;
          if (!width || !height) return;
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          if (!context) { close(); return; }
          phase.current = "encoding";
          context.drawImage(img, -left, -top);
          canvas.toBlob(blob => close(blob ?? undefined), "image/png");
        }} />}
      {selection && <span style={{ left: selection.left * 100 + "%", top: selection.top * 100 + "%", width: selection.width * 100 + "%", height: selection.height * 100 + "%" }} />}
    </div>
  </WorkspaceDialog>;
}
