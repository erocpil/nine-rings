import { useEffect, useRef, useState } from "react";
import {
  adjust,
  arrowDelta,
  resizeBox,
  frame,
  pixel,
  regionMemoryKey,
  rememberedRegion,
  restoreBox,
  toPNG,
  type Box,
  type Point,
} from "./geometry";

import type { Scope } from "./stitch";
import { CaptureIcon as Icon } from "./CaptureIcon";
import { Loupe } from "./Loupe";
export type RegionAction = "stitch" | "edit" | "clipboard" | "save";
export function Region({
  url,
  remember,
  quick,
  finish,
  back,
}: {
  url: string;
  remember: boolean;
  quick: boolean;
  finish: (png: Blob, scope: Scope, action?: RegionAction) => void;
  back: () => void;
}) {
  const img = useRef<HTMLImageElement>(null);
  const controls = useRef<HTMLDivElement>(null);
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
  const [loupe, toggle] = useState(
    () => localStorage.getItem("cross:capture:loupe") !== "false",
  );
  const [sizing, resize] = useState(false);
  const switchLoupe = () => {
    localStorage.setItem("cross:capture:loupe", String(!loupe));
    toggle(!loupe);
  };
  const key = (i: HTMLImageElement) =>
    regionMemoryKey(i.naturalWidth, i.naturalHeight);
  const confirm = async (action?: RegionAction, selection = box) => {
    const box = selection;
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
      if (remember) localStorage.setItem(key(image), rememberedRegion(box));
      finish(
        blob,
        {
          box,
          screenWidth: image.naturalWidth,
          screenHeight: image.naturalHeight,
        },
        action,
      );
    } catch (e) {
      fail(String(e));
      busy.current = false;
    }
  };
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || busy.current) return;
      if (sizing) {
        if (e.key === "Escape") {
          e.preventDefault();
          resize(false);
        }
        return;
      }
      if (e.target instanceof HTMLInputElement || e.altKey) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (!mod && k === "z" && !e.repeat) {
        e.preventDefault();
        switchLoupe();
        return;
      }
      if (
        e.code === "Space" &&
        !mod &&
        !(e.target instanceof HTMLButtonElement)
      ) {
        e.preventDefault();
        space.current = true;
        return;
      }
      if (drag.current) return;
      if (mod && k === "a" && size.w) {
        e.preventDefault();
        set({ x: 0, y: 0, ...size });
        return;
      }
      if (mod && (k === "c" || k === "s")) {
        e.preventDefault();
        void confirm(k === "c" ? "clipboard" : "save");
        return;
      }
      if (!mod && k === "e") {
        e.preventDefault();
        void confirm("edit");
        return;
      }
      if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        void confirm();
        return;
      }
      const delta = arrowDelta(e.key, e.shiftKey);
      if (box && delta) {
        e.preventDefault();
        set(
          mod
            ? (resizeBox(box, box.w + delta.x, box.h + delta.y, size) ?? box)
            : adjust(box, "move", delta, size.w, size.h),
        );
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") space.current = false;
    };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", up);
    };
  });
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !img.current) return;
    const p = pixel(e, img.current);
    let next: Box;
    if (space.current && box) {
      next = adjust(
        box,
        "move",
        { x: p.x - d.last.x, y: p.y - d.last.y },
        size.w,
        size.h,
      );
      d.at = d.edge
        ? p
        : { x: d.at.x + next.x - box.x, y: d.at.y + next.y - box.y };
      d.original = next;
    } else
      next = d.edge
        ? adjust(
            d.original,
            d.edge,
            { x: p.x - d.at.x, y: p.y - d.at.y },
            size.w,
            size.h,
          )
        : frame(d.at, p);
    set(next);
    d.last = p;
    return next;
  };
  const valid = box && box.w > 0 && box.h > 0;
  return (
    <section className="region">
      <div
        className="stage"
        onPointerDown={(e) => {
          if (!img.current || !size.w || !e.isPrimary || e.button !== 0) return;
          if (busy.current) return;
          resize(false);
          fail("");
          if (document.activeElement instanceof HTMLElement)
            document.activeElement.blur();
          const at = pixel(e, img.current);
          const edge = (e.target as HTMLElement).dataset.edge ?? "";
          const original = edge && box ? box : frame(at, at);
          drag.current = { id: e.pointerId, at, last: at, original, edge };
          e.currentTarget.setPointerCapture(e.pointerId);
          set(original);
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          const active = drag.current;
          if (!active || active.id !== e.pointerId) return;
          const selection = move(e);
          drag.current = undefined;
          // Use the release coordinates, not the previous React render.
          if (quick && !active.edge && selection?.w && selection.h)
            void confirm(undefined, selection);
        }}
        onPointerCancel={() => {
          drag.current = undefined;
        }}
        onDoubleClick={quick ? undefined : () => void confirm()}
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
      {loupe && <Loupe image={img} controls={controls} />}
      <div
        className="region-actions"
        ref={controls}
        style={{
          top:
            valid && box.y + box.h > size.h * 0.8 && box.y > size.h * 0.2
              ? 14
              : undefined,
        }}
      >
        {error && <span role="alert">{error}</span>}
        {sizing && valid ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const next = resizeBox(
                box,
                Number(form.get("w")),
                Number(form.get("h")),
                size,
              );
              if (next) {
                set(next);
                resize(false);
              }
            }}
          >
            <input
              autoFocus
              aria-label="选区宽度"
              name="w"
              type="number"
              min={1}
              max={size.w}
              required
              defaultValue={box.w}
            />
            ×{" "}
            <input
              aria-label="选区高度"
              name="h"
              type="number"
              min={1}
              max={size.h}
              required
              defaultValue={box.h}
            />
            <button type="submit">应用</button>
            <button type="button" onClick={() => resize(false)}>
              取消
            </button>
          </form>
        ) : (
          <>
            {valid ? (
              <button
                className="region-size"
                title="精确设置像素尺寸 · ⌘/Ctrl + 方向键调整"
                onClick={() => resize(true)}
              >
                <Icon name="resize" />
                {box.w + " × " + box.h + " px"}
              </button>
            ) : (
              <span>拖动选择区域 · {quick ? "松开复制" : "空格移动"}</span>
            )}
            <button
              type="button"
              aria-pressed={loupe}
              title="Z 开关像素放大镜 · G 复制颜色"
              onClick={switchLoupe}
            >
              <Icon name="lens" />
              放大镜
            </button>
            <button onClick={back}>
              <Icon name="back" />
              返回工具栏
            </button>
            {valid && (
              <>
                <button
                  title="直接标注 (E)"
                  onClick={() => void confirm("edit")}
                >
                  <Icon name="pen" />
                  标注
                </button>
                <button
                  title="以当前选区为第一段，准备向下接拍"
                  onClick={() => void confirm("stitch")}
                >
                  <Icon name="extend" />
                  长截图
                </button>
                <button
                  title="复制选区 (⌘/Ctrl + C)"
                  onClick={() => void confirm("clipboard")}
                >
                  <Icon name="copy" />
                  复制
                </button>
                <button
                  title="另存为 (⌘/Ctrl + S)"
                  onClick={() => void confirm("save")}
                >
                  <Icon name="save" />
                  另存为
                </button>
              </>
            )}
            <button
              className="primary"
              disabled={!valid}
              onClick={() => void confirm()}
            >
              确认 ↵
            </button>
          </>
        )}
      </div>
    </section>
  );
}
