import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { arrowDelta, frame, toPNG, type Box, type Point } from "./geometry";
import { ScreenAccess, screenAccessRequired } from "./ScreenAccess";
import {
  constrain,
  nextNumber,
  sourceDelta,
  dimensions,
  hit,
  initial,
  markBox,
  moveMark,
  record,
  replace,
  toSource,
  travel,
  type History,
  type Mark,
  type Scene,
  type Part,
  type Tool,
} from "./scene";
import { join, uncropped } from "./stitch";
import { CaptureIcon as Icon, IndependentCapture } from "./CaptureIcon";
import { paint } from "./paint";
import { detailRegion, detailScene, previewPixels } from "./preview";
import { useAnnotationView } from "./AnnotationView";
import { handleOf, resizeMark, type Handle } from "./handles";
import { MarkSelection } from "./MarkSelection";
import { MarkProperties, MarkTools } from "./MarkToolbar";
import { defaultStyle, toolFromKey, type MarkStyle } from "./tool-settings";

type Props = {
  url: string;
  target: string;
  busy: boolean;
  error: string;
  save: (png: Blob, to: string) => Promise<void>;
  back: () => void;
  retake: () => void;
  close: () => void;
  header: (
    close: () => void,
    disabled: boolean,
    controls?: ReactNode,
  ) => ReactNode;
  delay: number;
  extend?: (scene: Scene) => Promise<Part>;
};
type Gesture = {
  id: number;
  at: Point;
  index: number;
  mark?: Mark;
  crop?: Box;
  handle?: Handle;
};
type TextEdit = { index: number; mark: Mark };

export function Annotator(props: Props) {
  const [history, setHistory] = useState<History>();
  const [failure, fail] = useState("");
  useEffect(() => {
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (live) setHistory(initial(img));
    };
    img.onerror = () => {
      if (live) fail("无法打开截图");
    };
    img.src = props.url;
    return () => {
      live = false;
    };
  }, [props.url]);
  if (!history)
    return (
      <>
        {props.header(props.close, false)}
        <div role="status">{failure || "正在读取截图…"}</div>
      </>
    );
  return <Editor {...props} history={history} update={setHistory} />;
}

function Editor({
  history,
  update,
  delay,
  extend,
  target,
  busy,
  error,
  save,
  back,
  retake,
  close,
  header,
}: Props & { history: History; update: (h: History) => void }) {
  const independent = useContext(IndependentCapture);
  const [tool, choose] = useState<Tool>("arrow");
  const [styles, setStyles] = useState<Partial<Record<Tool, MarkStyle>>>({});
  const [selected, select] = useState(-1),
    [text, edit] = useState<TextEdit>();
  const [draft, preview] = useState<Gesture>();
  const drag = useRef<Gesture>();
  const [failure, fail] = useState(""),
    [encoding, encode] = useState(false);
  const [pending, review] = useState<Part>();
  const [capturing, capturingNext] = useState(false);
  const scene = pending ? join(history.now, pending) : history.now;
  const { w, h } = dimensions(scene);
  const locked = busy || encoding || capturing || !!pending;
  const current = scene.marks[selected];
  const kind = text?.mark.kind ?? current?.kind ?? tool;
  const { color, width } =
    text?.mark ?? current ?? styles[kind] ?? defaultStyle(kind);
  const remember = ({ color, width }: MarkStyle) =>
    setStyles((all) => ({ ...all, [kind]: { color, width } }));
  const [exit, requestExit] = useState<"close" | "back" | "retake">();
  const view = useAnnotationView(
    w,
    h,
    drag,
    busy || encoding || capturing || !!exit,
  );
  const { canvas, paper, stage, scale, area } = view;
  const dialog = useRef<HTMLDialogElement>(null);
  const actions = { close, back, retake };
  const leave = (to: keyof typeof actions) => {
    if (history.past.length || text || pending || drag.current) requestExit(to);
    else actions[to]();
  };
  useLayoutEffect(() => {
    if (exit) dialog.current?.showModal();
  }, [exit]);
  const commit = (s: Scene) => {
    update(record(history, s));
    fail("");
  };
  const reset = () => {
    drag.current = undefined;
    preview(undefined);
    select(-1);
    edit(undefined);
  };
  const pick = (next: Tool) => {
    reset();
    choose(next);
  };
  const append = async () => {
    if (!extend || locked) return;
    reset();
    fail("");
    capturingNext(true);
    try {
      const next = await extend(scene);
      review(next);
      view.fit();
    } catch (e) {
      if (e !== "CROSS_SCREEN_PICKER_CANCELLED") fail(String(e));
    } finally {
      capturingNext(false);
    }
  };
  const undo = (redo = false) => {
    reset();
    update(travel(history, redo));
  };
  const remove = () => {
    if (current) {
      commit(replace(scene, selected));
      reset();
    }
  };
  const duplicate = () => {
    if (!current) return;
    const copy = moveMark(
      current,
      sourceDelta(scene.turn, { x: 14, y: 14 }),
      scene.bounds,
    );
    if (copy.kind === "step") copy.text = nextNumber(scene);
    commit(replace(scene, scene.marks.length, copy));
    select(scene.marks.length);
  };
  const exportImage = async (to: string) => {
    if (locked || text) return;
    encode(true);
    fail("");
    const surface = document.createElement("canvas");
    try {
      paint(surface, scene);
      const blob = await toPNG(surface);
      surface.width = 0;
      await save(blob, to);
    } catch (e) {
      fail(String(e));
    } finally {
      surface.width = 0;
      encode(false);
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || exit || busy) return;
      if (
        e.key === "Escape" &&
        !(e.target instanceof HTMLInputElement) &&
        !locked
      ) {
        e.preventDefault();
        if (current || drag.current || text) reset();
        else leave("close");
        return;
      }
      if (e.key === "Escape" && (pending || capturing || encoding)) {
        e.preventDefault();
        review(undefined);
        return;
      }
      if (!text && !(e.target instanceof HTMLInputElement) && view.key(e))
        return;
      if (
        locked ||
        text ||
        drag.current ||
        e.altKey ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      const mod = e.metaKey || e.ctrlKey;
      const shortcut = !mod && !e.shiftKey && toolFromKey(e.key);
      if (shortcut) {
        e.preventDefault();
        if (!e.repeat) pick(shortcut);
        return;
      }
      const delta = arrowDelta(e.key, e.shiftKey);
      if (current && delta && !mod) {
        e.preventDefault();
        const handle = handleOf(e.target);
        if (handle) {
          const mark = resizeMark(
            scene,
            current,
            handle,
            sourceDelta(scene.turn, delta),
          );
          if (mark !== current) commit(replace(scene, selected, mark));
          return;
        }
        const moved = moveMark(
          current,
          sourceDelta(scene.turn, delta),
          scene.bounds,
        );
        if (
          moved.points[0].x !== current.points[0].x ||
          moved.points[0].y !== current.points[0].y
        )
          commit(replace(scene, selected, moved));
      } else if (mod && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void exportImage("clipboard");
      } else if (mod && e.key.toLowerCase() === "d" && current) {
        e.preventDefault();
        if (!e.repeat) duplicate();
      } else if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo(e.shiftKey);
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void exportImage("save");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        remove();
      } else if (
        e.key === "Enter" &&
        !(e.target instanceof HTMLButtonElement)
      ) {
        e.preventDefault();
        void exportImage(target);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  // Coalesce pointer movement into one paint per animation frame.
  const redraw = useRef<() => void>(() => {});
  const schedule = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    let id = 0;
    schedule.current = () => {
      if (id) return;
      id = requestAnimationFrame(() => {
        id = 0;
        redraw.current();
      });
    };
    return () => cancelAnimationFrame(id);
  }, []);
  const detail = scale >= 1 && w * h > previewPixels;
  useLayoutEffect(() => {
    if (!detail) return;
    const viewport = stage.current!;
    const request = schedule.current;
    viewport.addEventListener("scroll", request);
    return () => viewport.removeEventListener("scroll", request);
  }, [detail, stage]);
  useLayoutEffect(() => {
    const viewport = stage.current!;
    const surface = canvas.current!;
    const ratio = Math.min(
      1,
      Math.sqrt(previewPixels / (w * h)),
      scale * area.dpr,
    );
    const overlay = text ?? draft;
    const screen = overlay?.mark
      ? replace(scene, overlay.index, overlay.mark)
      : scene;
    // Only reuse pixels for scrolling. A change to the scene, zoom or
    // viewport resets this cache. Null records a whole-image fallback.
    let painted: Box | null | undefined;
    redraw.current = () => {
      if (!ratio) return;
      let region: Box | undefined;
      if (detail) {
        const visible = {
          x: viewport.scrollLeft / scale,
          y: viewport.scrollTop / scale,
          w: Math.min(w, area.width / scale),
          h: Math.min(h, area.height / scale),
        };
        if (
          painted &&
          visible.x >= painted.x &&
          visible.y >= painted.y &&
          visible.x + visible.w <= painted.x + painted.w &&
          visible.y + visible.h <= painted.y + painted.h
        )
          return;
        region = detailRegion(screen, visible);
        if (!region && painted === null) return;
      }
      try {
        paint(surface, region ? detailScene(screen, region) : screen, {
          scale: region ? 1 : ratio,
          seam: pending ? history.now.bounds.h : undefined,
          crop: draft?.crop,
        });
        surface.style.left = region ? region.x * scale + "px" : "";
        surface.style.top = region ? region.y * scale + "px" : "";
        surface.style.width = region ? region.w * scale + "px" : "";
        surface.style.height = region ? region.h * scale + "px" : "";
        painted = region ?? null;
      } catch (e) {
        fail(String(e));
      }
    };
    schedule.current();
  }, [
    scene,
    draft,
    text,
    w,
    h,
    scale,
    detail,
    area,
    canvas,
    stage,
    pending,
    history.now.bounds.h,
  ]);
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return toSource(scene, {
      x: Math.round(((e.clientX - r.left) * w) / r.width),
      y: Math.round(((e.clientY - r.top) * h) / r.height),
    });
  };
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (locked || text || e.button !== 0 || drag.current) return;
    canvas.current?.focus({ preventScroll: true });
    const at = point(e);
    const index = scene.marks.length;
    fail("");
    const handle = handleOf(e.target);
    if (current && handle) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, at, index: selected, handle };
      return;
    }
    select(-1);
    const d: Gesture = { id: e.pointerId, at, index };
    if (tool === "select") {
      const r = (5 * w) / e.currentTarget.getBoundingClientRect().width;
      let i = index - 1;
      while (i >= 0 && !hit(scene.marks[i], at, r)) i--;
      if (i < 0) return;
      select(i);
      d.index = i;
    } else if (tool !== "crop") {
      const mark: Mark = {
        kind: tool,
        color,
        width,
        points: [at],
        createdTurn: scene.turn,
      };
      if (tool === "text") {
        edit({ index, mark });
        return;
      }
      if (tool === "step") {
        mark.text = nextNumber(scene);
        commit(replace(scene, index, mark));
        return;
      }
      d.mark = mark;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = d;
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const pointer = point(e);
    const end = e.shiftKey
      ? constrain(tool, d.at, pointer, scene.bounds)
      : pointer;
    if (tool === "select") {
      const dx = end.x - d.at.x,
        dy = end.y - d.at.y;
      const mark = scene.marks[d.index];
      const resized = d.handle
        ? resizeMark(scene, mark, d.handle, { x: dx, y: dy }, e.shiftKey)
        : dx || dy
          ? moveMark(mark, { x: dx, y: dy }, scene.bounds)
          : mark;
      d.mark = resized !== mark ? resized : undefined;
    } else if (tool === "crop") d.crop = frame(d.at, end);
    else if (d.mark) {
      if (tool === "pen") {
        const last = d.mark.points[d.mark.points.length - 1];
        if (last.x !== end.x || last.y !== end.y) d.mark.points.push(end);
      } else d.mark.points = [d.at, end];
    }
    preview({ ...d });
  };
  const finish = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    move(e);
    drag.current = undefined;
    preview(undefined);
    if (d.crop?.w && d.crop.h) {
      commit({ ...scene, bounds: d.crop });
      choose("select");
      view.fit();
    }
    if (d.mark) {
      const b = markBox(d.mark);
      if (
        (b.w && b.h) ||
        ((b.w || b.h) && ["arrow", "line", "pen"].includes(d.mark.kind))
      )
        commit(replace(scene, d.index, d.mark));
    }
  };
  const style = (patch: MarkStyle) => {
    if (color === patch.color && width === patch.width) return;
    if (text) {
      edit({ ...text, mark: { ...text.mark, ...patch } });
      return;
    }
    remember(patch);
    if (current) commit(replace(scene, selected, { ...current, ...patch }));
  };
  return (
    <>
      {header(
        () => leave("close"),
        busy || capturing || encoding,
        view.controls,
      )}
      {exit && (
        <dialog
          className="discard-shot"
          ref={dialog}
          aria-labelledby="discard-question"
          onCancel={() => requestExit(undefined)}
        >
          <h2 id="discard-question">放弃尚未导出的截图修改？</h2>
          <p>当前标注、裁剪和拼接将无法恢复。</p>
          <footer>
            <button autoFocus onClick={() => requestExit(undefined)}>
              继续编辑
            </button>
            <button
              onClick={() => {
                requestExit(undefined);
                actions[exit]();
              }}
            >
              {exit === "back"
                ? "放弃并返回"
                : exit === "retake"
                  ? "放弃并重截"
                  : "放弃并关闭"}
            </button>
          </footer>
        </dialog>
      )}
      <MarkTools
        tool={tool}
        disabled={locked || !!text}
        onSelect={pick}
        onRotate={() => {
          reset();
          commit({ ...scene, turn: (scene.turn + 1) % 4 });
        }}
      />
      <MarkProperties
        kind={kind}
        color={color}
        width={width}
        onStyle={style}
        disabled={locked}
      >
        {text ? (
          <form
            className="mark-text"
            onSubmit={(e) => {
              e.preventDefault();
              if (!text.mark.text?.trim()) return;
              const original = scene.marks[text.index];
              if (
                !original ||
                original.text !== text.mark.text ||
                original.color !== text.mark.color ||
                original.width !== text.mark.width
              ) {
                remember(text.mark);
                commit(replace(scene, text.index, text.mark));
              }
              edit(undefined);
              choose("select");
              select(text.index);
            }}
          >
            <input
              autoFocus
              aria-label="标注文字"
              maxLength={500}
              placeholder="输入文字，回车确认"
              value={text.mark.text ?? ""}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  edit(undefined);
                }
              }}
              onChange={(e) =>
                edit({ ...text, mark: { ...text.mark, text: e.target.value } })
              }
            />
            <button type="submit" className="primary">
              确定
            </button>
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
          </form>
        ) : (
          <fieldset className="mark-actions" aria-label="标注操作">
            <button
              aria-label="撤销"
              disabled={!history.past.length}
              title="撤销 (⌘/Ctrl Z)"
              onClick={() => undo()}
            >
              <Icon name="undo" />
              <span>撤销</span>
            </button>
            <button
              aria-label="重做"
              disabled={!history.future.length}
              title="重做 (⌘/Ctrl Shift Z)"
              onClick={() => undo(true)}
            >
              <Icon name="redo" />
              <span>重做</span>
            </button>
            <button
              disabled={!current}
              aria-label="创建副本"
              onClick={duplicate}
              title="创建标注副本 (⌘/Ctrl + D)"
            >
              <Icon name="copy" />
              <span>创建副本</span>
            </button>
            <button
              aria-label="删除"
              disabled={!current}
              title="删除选中标注 (Delete)"
              onClick={remove}
            >
              <Icon name="remove" />
              <span>删除</span>
            </button>
            {current?.kind === "text" && (
              <button onClick={() => edit({ index: selected, mark: current })}>
                编辑文字
              </button>
            )}
          </fieldset>
        )}
      </MarkProperties>
      {pending && (
        <div className="join">
          <span>检查接缝 · 重叠高度</span>
          <input
            type="range"
            aria-label="重叠高度"
            min={Math.max(
              0,
              history.now.bounds.h + pending.image.naturalHeight - 16384,
            )}
            max={pending.image.naturalHeight - 1}
            value={pending.skip}
            onChange={(e) => review({ ...pending, skip: +e.target.value })}
          />
          <span>{pending.skip} px</span>
          <button onClick={() => review(undefined)}>取消拼接</button>
          <button
            className="primary"
            onClick={() => {
              commit(scene);
              review(undefined);
            }}
          >
            确认拼接
          </button>
        </div>
      )}
      <div className="mark-scroll" ref={stage}>
        <div
          className="mark-paper"
          ref={paper}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={reset}
          onDoubleClick={() => {
            // PointerEvent.detail is zero in Chromium and Firefox. The second
            // pointerdown has already selected the mark under the pointer.
            if (
              !locked &&
              !text &&
              tool === "select" &&
              current?.kind === "text"
            )
              edit({ index: selected, mark: current });
          }}
        >
          <canvas
            ref={canvas}
            tabIndex={-1}
            aria-label="截图标注画布"
            style={{
              cursor: `var(--mark-pointer, ${tool === "select" ? "move" : tool === "text" ? "text" : "crosshair"})`,
              imageRendering: scale > 1 ? "pixelated" : "auto",
            }}
          />
          {current && !locked && !text && (
            <MarkSelection
              scene={scene}
              mark={draft?.mark ?? current}
              scale={scale}
            />
          )}
        </div>
      </div>
      {failure === screenAccessRequired ? (
        <ScreenAccess />
      ) : (
        (failure || error) && <div role="alert">{failure || error}</div>
      )}
      <footer>
        {extend && (
          <button
            disabled={locked || !!text || !uncropped(scene)}
            title={
              uncropped(scene)
                ? "工具栏隐藏后手动向下滚动，保留部分重叠画面"
                : "请在裁剪和旋转前拼接"
            }
            onClick={() => void append()}
          >
            <Icon name="extend" />
            长截图 · {delay} 秒后接拍
          </button>
        )}
        <button disabled={locked} onClick={() => leave("back")}>
          <Icon name="back" />
          返回工具栏
        </button>
        <button disabled={locked} onClick={() => leave("retake")}>
          <Icon name="retake" />
          重截
        </button>
        {(independent && target === "clipboard"
          ? ["save", "clipboard"]
          : ["clipboard", "save"]
        ).map((to) => (
          <button
            key={to}
            disabled={locked || !!text}
            className={target === to ? "mark-default" : undefined}
            title={
              to === "clipboard"
                ? "复制合成后的截图 (⌘/Ctrl + C)"
                : "另存为 (⌘/Ctrl + S)"
            }
            onClick={() => void exportImage(to)}
          >
            <Icon name={to === "clipboard" ? "copy" : "save"} />
            {to === "clipboard" ? "复制" : "另存为"}
          </button>
        ))}
        {target !== "clipboard" && target !== "save" && (
          <button
            className="primary"
            disabled={locked || !!text}
            onClick={() => void exportImage(target)}
          >
            <Icon name="save" />
            {target === "origin" ? "送回" : "保存到桌面"}
          </button>
        )}
      </footer>
    </>
  );
}
