import { useEffect, useRef, type RefObject } from "react";
import { copyToClipboard } from "../../../lib/clipboard";
import { clamp } from "./geometry";

// Read only the 15 × 15 patch, never a full-resolution canvas on pointermove.
export function Loupe({
  image,
  controls,
}: {
  image: RefObject<HTMLImageElement>;
  controls: RefObject<HTMLDivElement>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const patch = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLOutputElement>(null);
  useEffect(() => {
    const img = image.current,
      box = panel.current,
      canvas = patch.current,
      text = label.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    const stage = img?.parentElement;
    if (!img || !stage || !box || !text || !ctx) return;
    let frame = 0,
      timer = 0,
      hex = "",
      clientX = 0,
      clientY = 0;
    const paint = () => {
      frame = 0;
      const r = img.getBoundingClientRect();
      if (
        !img.naturalWidth ||
        !r.width ||
        clientX < r.left ||
        clientY < r.top ||
        clientX > r.right ||
        clientY > r.bottom
      ) {
        box.hidden = true;
        return;
      }
      const x = clamp(
        Math.floor(((clientX - r.left) * img.naturalWidth) / r.width),
        img.naturalWidth - 1,
      );
      const y = clamp(
        Math.floor(((clientY - r.top) * img.naturalHeight) / r.height),
        img.naturalHeight - 1,
      );
      ctx.clearRect(0, 0, 15, 15);
      ctx.drawImage(img, x - 7, y - 7, 15, 15, 0, 0, 15, 15);
      hex =
        "#" +
        Array.from(ctx.getImageData(7, 7, 1, 1).data.subarray(0, 3), (v) =>
          v.toString(16).padStart(2, "0"),
        )
          .join("")
          .toUpperCase();
      box.hidden = false;
      box.style.setProperty("--sample", hex);
      text.value = hex;
      const { offsetWidth: w, offsetHeight: h } = box;
      const bar = controls.current?.getBoundingClientRect();
      const left = clamp(
        clientX + 20 + w + 6 <= innerWidth ? clientX + 20 : clientX - 20 - w,
        innerWidth - w,
      );
      let top = clamp(
        clientY + 20 + h + 6 <= innerHeight ? clientY + 20 : clientY - 20 - h,
        innerHeight - h,
      );
      if (
        bar &&
        left < bar.right &&
        left + w > bar.left &&
        top + h + 8 > bar.top &&
        top < bar.bottom + 8
      ) {
        top =
          bar.top >= h + 8
            ? bar.top - h - 8
            : Math.min(bar.bottom + 8, innerHeight - h);
      }
      box.style.left = left + "px";
      box.style.top = Math.max(0, top) + "px";
    };
    const move = (event: PointerEvent) => {
      clientX = event.clientX;
      clientY = event.clientY;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      box.hidden = true;
    };
    const copy = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.key.toLowerCase() !== "g" ||
        e.target instanceof HTMLInputElement
      )
        return;
      if (frame) {
        cancelAnimationFrame(frame);
        paint();
      }
      if (!hex || box.hidden) return;
      e.preventDefault();
      const feedback = (note: string) => {
        if (!box.isConnected) return;
        text.value = note;
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          text.value = hex;
        }, 1000);
      };
      void copyToClipboard(hex, { reportFailure: true }).then(
        () => feedback("已复制"),
        () => feedback("复制失败"),
      );
    };
    stage.addEventListener("pointermove", move);
    stage.addEventListener("pointerleave", leave);
    window.addEventListener("keydown", copy);
    return () => {
      leave();
      clearTimeout(timer);
      stage.removeEventListener("pointermove", move);
      stage.removeEventListener("pointerleave", leave);
      window.removeEventListener("keydown", copy);
    };
  }, [image, controls]);
  return (
    <div hidden className="loupe" ref={panel} aria-hidden="true">
      <div>
        <canvas width="15" height="15" ref={patch} />
      </div>
      <footer>
        <i />
        <output ref={label} />
        <kbd>G</kbd>
      </footer>
    </div>
  );
}
