import { useEffect, useRef, useState, type PointerEvent } from "react";
import { frame, toPNG, type Box, type Point } from "./geometry";
import {
  dimensions,
  hit,
  initial,
  markBox,
  moveMark,
  record,
  replace,
  tools,
  toSource,
  travel,
  type History,
  type Mark,
  type Scene,
  type Tool,
} from "./scene";
import { paint } from "./paint";

type Props = {
  url: string;
  target: string;
  busy: boolean;
  error: string;
  save: (png: Blob, to: string) => Promise<void>;
  back: () => void;
};
type Gesture = {
  id: number;
  at: Point;
  index: number;
  mark?: Mark;
  crop?: Box;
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
  if (!history) return <div role="status">{failure || "正在读取截图…"}</div>;
  return <Editor {...props} history={history} update={setHistory} />;
}

function Editor({
  history,
  update,
  target,
  busy,
  error,
  save,
  back,
}: Props & { history: History; update: (h: History) => void }) {
  const [tool, choose] = useState<Tool>("arrow");
  const [color, tint] = useState("#ed4141"),
    [width, weight] = useState(5);
  const [selected, select] = useState(-1),
    [text, edit] = useState<TextEdit>();
  const [draft, preview] = useState<Gesture>();
  const drag = useRef<Gesture>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [failure, fail] = useState(""),
    [encoding, encode] = useState(false);
  const [zoom, setZoom] = useState(0);
  const scene = history.now;
  const { w, h } = dimensions(scene);
  const locked = busy || encoding;
  const current = scene.marks[selected];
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
      if (e.isComposing || locked || e.target instanceof HTMLInputElement)
        return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo(e.shiftKey);
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void exportImage("save");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        remove();
      } else if (e.key === "Escape" && (current || drag.current || text)) {
        e.preventDefault();
        reset();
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
  useEffect(() => {
    const area = stage.current!,
      surface = canvas.current!;
    let id = 0;
    const redraw = () => {
      cancelAnimationFrame(id);
      id = requestAnimationFrame(() => {
        const css =
          zoom || Math.min(area.clientWidth / w, area.clientHeight / h, 1);
        const ratio = Math.min(
          1,
          Math.sqrt(3500000 / (w * h)),
          css * window.devicePixelRatio,
        );
        if (!ratio) return;
        surface.style.width = w * css + "px";
        surface.style.height = h * css + "px";
        const screen = draft?.mark
          ? replace(scene, draft.index, draft.mark)
          : scene;
        try {
          paint(surface, screen, {
            scale: ratio,
            crop: draft?.crop,
            selection: current && !draft ? markBox(current) : undefined,
          });
        } catch (e) {
          fail(String(e));
        }
      });
    };
    const observer = new ResizeObserver(redraw);
    observer.observe(area);
    redraw();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(id);
    };
  }, [scene, draft, current, w, h, zoom]);
  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return toSource(scene, {
      x: Math.round(((e.clientX - r.left) * w) / r.width),
      y: Math.round(((e.clientY - r.top) * h) / r.height),
    });
  };
  const start = (e: PointerEvent<HTMLCanvasElement>) => {
    if (locked || text || e.button !== 0 || drag.current) return;
    const at = point(e);
    const index = scene.marks.length;
    fail("");
    select(-1);
    const d: Gesture = { id: e.pointerId, at, index };
    if (tool === "select") {
      const r = (5 * w) / e.currentTarget.getBoundingClientRect().width;
      let i = index - 1;
      while (i >= 0 && !hit(scene.marks[i], at, r)) i--;
      if (i < 0) return;
      select(i);
      const mark = scene.marks[i];
      tint(mark.color);
      weight(mark.width);
      if (mark.kind === "text" && e.detail >= 2) {
        edit({ index: i, mark });
        return;
      }
      d.index = i;
    } else if (tool !== "crop") {
      const mark: Mark = { kind: tool, color, width, points: [at] };
      if (tool === "text") {
        edit({ index, mark });
        return;
      }
      if (tool === "step") {
        mark.text = String(
          1 + scene.marks.filter((m) => m.kind === "step").length,
        );
        commit(replace(scene, index, mark));
        return;
      }
      d.mark = mark;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = d;
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const end = point(e);
    if (tool === "select") {
      const dx = end.x - d.at.x,
        dy = end.y - d.at.y;
      d.mark =
        dx || dy
          ? moveMark(scene.marks[d.index], { x: dx, y: dy }, scene.bounds)
          : undefined;
    } else if (tool === "crop") d.crop = frame(d.at, end);
    else if (d.mark) {
      if (tool === "pen") {
        const last = d.mark.points[d.mark.points.length - 1];
        if (last.x !== end.x || last.y !== end.y) d.mark.points.push(end);
      } else d.mark.points = [d.at, end];
    }
    preview({ ...d });
  };
  const finish = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    move(e);
    drag.current = undefined;
    preview(undefined);
    if (d.crop?.w && d.crop.h) {
      commit({ ...scene, bounds: d.crop });
      choose("select");
      setZoom(0);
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
  const style = (patch: Partial<Mark>) => {
    if (current) commit(replace(scene, selected, { ...current, ...patch }));
  };
  return (
    <>
      <fieldset className="mark-tools" disabled={locked || !!text}>
        {Object.entries(tools).map(([k, title]) => (
          <button
            key={k}
            aria-pressed={tool === k}
            onClick={() => {
              reset();
              choose(k as Tool);
            }}
          >
            {title}
          </button>
        ))}
        <button
          onClick={() => {
            reset();
            commit({ ...scene, turn: (scene.turn + 1) % 4 });
          }}
        >
          旋转 ↻
        </button>
      </fieldset>
      <fieldset className="mark-style" disabled={locked || !!text}>
        <label>
          颜色{" "}
          <input
            aria-label="标注颜色"
            type="color"
            value={color}
            onChange={(e) => {
              tint(e.target.value);
              style({ color: e.target.value });
            }}
          />
        </label>
        <label>
          粗细{" "}
          <select
            aria-label="标注粗细"
            value={width}
            onChange={(e) => {
              const value = +e.target.value;
              weight(value);
              style({ width: value });
            }}
          >
            {[2, 3, 5, 8, 12, 16].map((v) => (
              <option value={v} key={v}>
                {v} px
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!history.past.length}
          title="撤销 (⌘/Ctrl Z)"
          onClick={() => undo()}
        >
          撤销
        </button>
        <button
          disabled={!history.future.length}
          title="重做 (⌘/Ctrl Shift Z)"
          onClick={() => undo(true)}
        >
          重做
        </button>
        <button disabled={!current} onClick={remove}>
          删除
        </button>
        {current?.kind === "text" && (
          <button onClick={() => edit({ index: selected, mark: current })}>
            编辑文字
          </button>
        )}
        <span>
          {w} × {h} px
        </span>
        <select
          aria-label="预览缩放"
          value={zoom}
          onChange={(e) => setZoom(+e.target.value)}
        >
          <option value={0}>适应窗口</option>
          {[0.5, 1, 2].map((v) => (
            <option key={v} value={v}>
              {v * 100}%
            </option>
          ))}
        </select>
      </fieldset>
      {text && (
        <form
          className="mark-text"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.mark.text?.trim()) return;
            commit(replace(scene, text.index, text.mark));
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
              if (e.key === "Escape") {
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
      )}
      <div className="mark-scroll" ref={stage}>
        <canvas
          ref={canvas}
          aria-label="截图标注画布"
          style={{
            cursor:
              tool === "select"
                ? "move"
                : tool === "text"
                  ? "text"
                  : "crosshair",
          }}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={reset}
        />
      </div>
      {(failure || error) && <div role="alert">{failure || error}</div>}
      <footer>
        <button disabled={locked} onClick={back}>
          重截
        </button>
        <button
          disabled={locked || !!text}
          onClick={() => void exportImage("clipboard")}
        >
          复制
        </button>
        <button
          disabled={locked || !!text}
          onClick={() => void exportImage("save")}
        >
          另存为
        </button>
        {target !== "clipboard" && target !== "save" && (
          <button
            className="primary"
            disabled={locked || !!text}
            onClick={() => void exportImage(target)}
          >
            {target === "origin" ? "送回" : "保存到桌面"}
          </button>
        )}
      </footer>
    </>
  );
}
