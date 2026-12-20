import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { CaptureIcon as Icon } from "./CaptureIcon";
import { stepZoom, zoomScroll, zoomSteps } from "./zoom";
import type { Point } from "./geometry";

type Area = { width: number; height: number; dpr: number };
type Pan = Point & { id: number };

export function useAnnotationView(
  w: number,
  h: number,
  drawing: RefObject<unknown>,
  disabled: boolean,
  seam?: number,
) {
  const stage = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [area, setArea] = useState<Area>({ width: 0, height: 0, dpr: 1 });
  const [zoom, setZoom] = useState(0);
  const previous = useRef<{
    area: Area;
    width: number;
    height: number;
    left: number;
    top: number;
    seam?: number;
  }>();
  const [inspection, inspectAt] = useState<{ y: number }>();
  const applied = useRef<typeof inspection>();
  const focus = useRef<Point>();
  const hand = useRef(false);
  const pan = useRef<Pan>();
  const fit = Math.min(area.width / w, area.height / h, 1);
  const scale = zoom || fit;
  const width = scale * w,
    height = scale * h;

  useLayoutEffect(() => {
    const el = stage.current!;
    const measure = () => {
      const width = el.clientWidth,
        height = el.clientHeight,
        dpr = window.devicePixelRatio;
      setArea((old) =>
        old.width === width && old.height === height && old.dpr === dpr
          ? old
          : { width, height, dpr },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    if (!scale) return;
    const el = stage.current!,
      image = paper.current!;
    const old = previous.current;
    // WebKit truncates fractional scroll positions. Preserve the requested
    // offset across zoom steps until the user actually moves the viewport.
    const scroll = (actual: number, requested: number) =>
      actual === Math.round(requested) ? requested : actual;
    const x = el.scrollLeft,
      y = el.scrollTop;
    let left = 0,
      top = 0;
    image.style.width = width + "px";
    image.style.height = height + "px";
    if (old && zoom) {
      left = zoomScroll(
        old.area.width,
        area.width,
        old.width,
        width,
        scroll(x, old.left),
        focus.current?.x,
      );
      top = zoomScroll(
        old.area.height,
        area.height,
        old.height,
        height,
        scroll(y, old.top),
        focus.current?.y,
      );
    }
    // Inspect new frames at native resolution, even after many appends.
    // Changing the overlap must not move the seam away from the reader.
    if (inspection && applied.current !== inspection) {
      applied.current = inspection;
      left = Math.max(0, (width - area.width) / 2);
      top = Math.max(
        0,
        Math.min(height - area.height, inspection.y * scale - area.height / 2),
      );
    } else if (
      zoom &&
      old?.seam !== undefined &&
      seam !== undefined &&
      old.width === width &&
      old.area === area
    ) {
      top = y + (seam - old.seam) * scale;
    }
    el.scrollLeft = Math.round(left);
    el.scrollTop = Math.round(top);
    focus.current = undefined;
    previous.current = { area, width, height, left, top, seam };
  }, [area, height, width, scale, zoom, inspection, seam]);

  useEffect(() => {
    const el = stage.current!;
    let amount = 0,
      last = 0;
    const wheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
      event.preventDefault();
      if (disabled || pan.current || drawing.current) return;
      // Trackpads send many small deltas for one gesture. Keep plain scroll
      // native, and only consume deliberate modified wheel steps.
      if (event.timeStamp - last > 180 || amount * event.deltaY < 0) amount = 0;
      last = event.timeStamp;
      amount += event.deltaY * (event.deltaMode ? 24 : 1);
      if (Math.abs(amount) < 24) return;
      const direction = amount < 0 ? 1 : -1;
      amount = 0;
      if (stepZoom(zoom, fit, direction) === zoom) return;
      const rect = el.getBoundingClientRect();
      focus.current = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
      setZoom((value) => stepZoom(value, fit, direction));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [disabled, drawing, fit, zoom]);

  useEffect(() => {
    const el = stage.current!;
    const release = () => {
      const active = pan.current;
      pan.current = undefined;
      if (active && el.hasPointerCapture(active.id))
        el.releasePointerCapture(active.id);
      delete el.dataset.panning;
    };
    const blur = () => {
      release();
      hand.current = false;
      delete el.dataset.hand;
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.key === " ") {
        hand.current = false;
        delete el.dataset.hand;
      }
    };
    const start = (e: PointerEvent) => {
      if (
        disabled ||
        drawing.current ||
        pan.current ||
        (e.button !== 1 && !(e.button === 0 && hand.current))
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      canvas.current?.focus({ preventScroll: true });
      el.setPointerCapture(e.pointerId);
      pan.current = {
        id: e.pointerId,
        x: e.clientX + el.scrollLeft,
        y: e.clientY + el.scrollTop,
      };
      el.dataset.panning = "";
    };
    const move = (e: PointerEvent) => {
      const p = pan.current;
      if (!p || e.pointerId !== p.id) return;
      el.scrollLeft = p.x - e.clientX;
      el.scrollTop = p.y - e.clientY;
    };
    const finish = (e: PointerEvent) => {
      if (pan.current?.id === e.pointerId) release();
    };
    el.addEventListener("pointerdown", start, true);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", finish);
    el.addEventListener("lostpointercapture", finish);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    return () => {
      blur();
      el.removeEventListener("pointerdown", start, true);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", finish);
      el.removeEventListener("pointercancel", finish);
      el.removeEventListener("lostpointercapture", finish);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
    };
  }, [disabled, drawing]);

  const change = (value: number) => {
    focus.current = undefined;
    setZoom(value);
  };
  const smaller = stepZoom(zoom, fit, -1),
    bigger = stepZoom(zoom, fit, 1);
  const key = (e: KeyboardEvent) => {
    if (
      disabled ||
      e.altKey ||
      e.isComposing ||
      drawing.current ||
      e.defaultPrevented
    )
      return false;
    const mod = e.metaKey || e.ctrlKey;
    if (
      !mod &&
      e.key === " " &&
      (!(
        e.target instanceof HTMLButtonElement ||
        e.target instanceof HTMLSelectElement
      ) ||
        stage.current?.matches(":hover"))
    ) {
      hand.current = true;
      stage.current!.dataset.hand = "";
    } else if (mod && !pan.current) {
      if (e.key === "+" || e.key === "=") change(bigger);
      else if (e.key === "-") change(smaller);
      else if (e.key === "0") change(0);
      else if (e.key === "1") change(1);
      else return false;
    } else return false;
    e.preventDefault();
    return true;
  };
  const controls = (
    <>
      <span className="mark-dimensions">
        {w} × {h} px
      </span>
      <fieldset className="mark-zoom" aria-label="画布视图" disabled={disabled}>
        <button
          aria-label="缩小预览"
          title="缩小预览 (⌘/Ctrl −)"
          disabled={smaller === zoom}
          onClick={() => change(smaller)}
        >
          <Icon name="minus" />
        </button>
        <select
          aria-label="预览缩放"
          value={zoom}
          title="⌘/Ctrl + 滚轮围绕指针缩放 · 按住空格拖动画布"
          onChange={(e) => change(+e.target.value)}
        >
          <option value={0}>
            适应 · {Math.max(1, Math.round(fit * 100))}%
          </option>
          {zoomSteps.map((v) => (
            <option key={v} value={v}>
              {v * 100}%
            </option>
          ))}
        </select>
        <button
          aria-label="放大预览"
          title="放大预览 (⌘/Ctrl +)"
          disabled={bigger === zoom}
          onClick={() => change(bigger)}
        >
          <Icon name="plus" />
        </button>
        <button
          aria-label="适应窗口"
          title="适应窗口 (⌘/Ctrl 0) · 100% (⌘/Ctrl 1)"
          onClick={() => change(0)}
        >
          <Icon name="fit" />
        </button>
      </fieldset>
    </>
  );
  return {
    canvas,
    paper,
    stage,
    scale,
    area,
    controls,
    key,
    fit: () => change(0),
    inspect: (y: number) => {
      change(1);
      inspectAt({ y });
    },
  };
}
