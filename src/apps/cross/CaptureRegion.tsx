import { useEffect, useRef, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";

type Point = { x: number; y: number };

/** Windows captures a virtual desktop, then crops in memory at the original
 * pixel density. Only the resulting PNG is sent to the destination. */
export function CaptureRegion({ image, finish }: { image: Blob; finish: (result?: Blob) => void }) {
  const [url, setUrl] = useState("");
  const start = useRef<Point>();
  const [selection, setSelection] = useState<{ left: number; top: number; width: number; height: number }>();
  useEffect(() => {
    const src = URL.createObjectURL(image);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [image]);
  const drag = (event: React.PointerEvent<HTMLImageElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
    const from = start.current;
    if (!from) return;
    const box = { left: Math.min(point.x, from.x), top: Math.min(point.y, from.y), width: Math.abs(point.x - from.x), height: Math.abs(point.y - from.y) };
    setSelection(box);
    return box;
  };
  return <WorkspaceDialog title="拖动选择截屏区域" className="cross-region" onClose={() => finish()}>
    <div className="cross-region-image">
      {url && <img alt="桌面预览" src={url} draggable={false} onError={() => finish()} onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = event.currentTarget.getBoundingClientRect();
        start.current = { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
        setSelection(undefined);
      }} onPointerMove={drag} onPointerCancel={() => { start.current = undefined; setSelection(undefined); }}
        onPointerUp={event => {
          const box = drag(event);
          start.current = undefined;
          if (!box) return;
          const img = event.currentTarget;
          const width = Math.round(box.width * img.naturalWidth), height = Math.round(box.height * img.naturalHeight);
          if (!width || !height) return;
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          if (!context) { finish(); return; }
          context.drawImage(img, -Math.round(box.left * img.naturalWidth), -Math.round(box.top * img.naturalHeight));
          canvas.toBlob(blob => finish(blob ?? undefined), "image/png");
        }} />}
      {selection && <span style={{ left: selection.left * 100 + "%", top: selection.top * 100 + "%", width: selection.width * 100 + "%", height: selection.height * 100 + "%" }} />}
    </div>
  </WorkspaceDialog>;
}
