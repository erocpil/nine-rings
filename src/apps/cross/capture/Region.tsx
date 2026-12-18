import { useEffect, useRef, useState } from "react";
import {
  adjust,
  frame,
  pixel,
  restoreBox,
  toPNG,
  type Box,
  type Point,
} from "./geometry";

import type { Scope } from "./stitch";
export function Region({
  url,
  remember,
  finish,
  back,
}: {
  url: string;
  remember: boolean;
  finish: (png: Blob, scope: Scope) => void;
  back: () => void;
}) {
  const img = useRef<HTMLImageElement>(null);
  const drag = useRef<{
    id: number;
    at: Point;
    edge: string;
    original: Box;
    last: Point;
  }>();
  const space = useRef(false);
  const [box, set] = useState<Box>();
  const [size, dimensions] = useState({ w: 0, h: 0 });
  const [error, fail] = useState("");
  const busy = useRef(false);
  const key = (i: HTMLImageElement) =>
    "cross:capture-region:" + i.naturalWidth + "x" + i.naturalHeight;
  const confirm = async () => {
    const image = img.current;
    if (!box?.w || !box.h || !image || busy.current) return;
    busy.current = true;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = box.w;
      canvas.height = box.h;
      canvas
        .getContext("2d")!
        .drawImage(image, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      const blob = await toPNG(canvas);
      if (!img.current) return;
      if (remember) localStorage.setItem(key(image), JSON.stringify(box));
      finish(blob, {
        box,
        screenWidth: image.naturalWidth,
        screenHeight: image.naturalHeight,
      });
    } catch (e) {
      fail(String(e));
      busy.current = false;
    }
  };
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void confirm();
      }
      if (e.code === "Space") {
        e.preventDefault();
        space.current = true;
      }
      if (box && e.key.startsWith("Arrow")) {
        const step = e.shiftKey ? 10 : 1;
        const x =
          e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const y =
          e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        set(adjust(box, "move", { x, y }, size.w, size.h));
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") space.current = false;
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", up);
    };
  });
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !img.current) return;
    const p = pixel(e, img.current);
    if (space.current && box) {
      const next = adjust(
        box,
        "move",
        { x: p.x - d.last.x, y: p.y - d.last.y },
        size.w,
        size.h,
      );
      d.at = { x: d.at.x + next.x - box.x, y: d.at.y + next.y - box.y };
      d.original = next;
      set(next);
    } else
      set(
        d.edge
          ? adjust(
              d.original,
              d.edge,
              { x: p.x - d.at.x, y: p.y - d.at.y },
              size.w,
              size.h,
            )
          : frame(d.at, p),
      );
    d.last = p;
  };
  const valid = box && box.w > 0 && box.h > 0;
  return (
    <section className="region">
      <div
        className="stage"
        onPointerDown={(e) => {
          if (!img.current || !size.w || !e.isPrimary || e.button !== 0) return;
          const at = pixel(e, img.current);
          const edge = (e.target as HTMLElement).dataset.edge ?? "";
          const original = edge && box ? box : frame(at, at);
          drag.current = { id: e.pointerId, at, last: at, original, edge };
          e.currentTarget.setPointerCapture(e.pointerId);
          set(original);
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          move(e);
          drag.current = undefined;
        }}
        onPointerCancel={() => {
          drag.current = undefined;
        }}
        onDoubleClick={() => void confirm()}
      >
        <img
          draggable={false}
          alt="截屏底图"
          src={url}
          style={{
            width: size.h
              ? "min(100vw, " + (100 * size.w) / size.h + "vh)"
              : "100vw",
          }}
          ref={img}
          onLoad={(e) => {
            const i = e.currentTarget;
            dimensions({ w: i.naturalWidth, h: i.naturalHeight });
            if (remember)
              set(
                restoreBox(
                  localStorage.getItem(key(i)),
                  i.naturalWidth,
                  i.naturalHeight,
                ),
              );
          }}
        />
        {valid && (
          <div
            className="selection"
            data-edge="move"
            style={{
              left: (box.x / size.w) * 100 + "%",
              top: (box.y / size.h) * 100 + "%",
              width: (box.w / size.w) * 100 + "%",
              height: (box.h / size.h) * 100 + "%",
            }}
          >
            {["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((edge) => (
              <i
                key={edge}
                data-edge={edge}
                style={{
                  cursor: edge + "-resize",
                  left: edge.includes("w")
                    ? "0"
                    : edge.includes("e")
                      ? "100%"
                      : "50%",
                  top: edge.includes("n")
                    ? "0"
                    : edge.includes("s")
                      ? "100%"
                      : "50%",
                }}
              />
            ))}
          </div>
        )}
      </div>
      <div
        className="region-actions"
        style={{
          top:
            valid && box.y + box.h > size.h * 0.8 && box.y > size.h * 0.2
              ? 14
              : undefined,
        }}
      >
        <span>
          {error ||
            (valid ? box.w + " × " + box.h + " px" : "拖动选择区域 · 空格移动")}
        </span>
        <button onClick={back}>重选屏幕</button>
        <button
          className="primary"
          disabled={!valid}
          onClick={() => void confirm()}
        >
          确认 ↵
        </button>
      </div>
    </section>
  );
}
