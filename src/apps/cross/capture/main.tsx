import { createRoot } from "react-dom/client";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { SCREENSHOT_DRAG_TYPE } from "../../../lib/local-files/browser-drag";
import { nextPart, type Scope } from "./stitch";
import { Annotator } from "./Annotator";
import { Region, type RegionAction } from "./Region";
import { readClipboardPng } from "../screenshot";
import { applyCaptureAppearance, type CaptureAppearance } from "./appearance";
import {
  CaptureAppName,
  ScreenAccess,
  screenAccessRequired,
} from "./ScreenAccess";
import { ShortcutField } from "./ShortcutField";
import { useWindowSelection } from "./WindowSelection";
import { CaptureIcon as Icon, IndependentCapture } from "./CaptureIcon";
import { useCaptureTheme } from "./CaptureTheme";
import { measureCaptureOptionsHeight } from "./toolbar-size";
import {
  captureOptionsHeightChanged,
  captureOptionsMeasuring,
  captureOptionsMounted,
  captureToolbarBusy,
  captureToolbarShowsOptions,
  type CaptureToolbarPhase,
} from "./options-layout";
import "./studio.css";
import "../controls.css";
import "./independent.css";

type Info = {
  appearance?: CaptureAppearance;
  independent?: boolean;
  captureApp?: boolean;
  shortcutApp?: boolean;
  destination: string | null;
  platform: string;
  shortcut: string;
  quickShortcut?: string;
  quick?: boolean;
  screens: {
    name: string | null;
    size: { width: number; height: number };
    scaleFactor: number;
  }[];
};
type Mode = "region" | "window" | "full";
type View = "bar" | "options" | "region" | "thumb" | "edit";
const modes: Record<Mode, string> = {
  full: "全屏",
  window: "窗口",
  region: "区域",
};
const layout = (
  view: View | "close" | "drag" | "edit-maximize" | "edit-restore",
  screen: number,
  height?: number,
) =>
  invoke(
    "workbench_capture_layout",
    height ? { view, screen, height } : { view, screen },
  );
const close = () => void layout("close", 0).catch(() => window.close());
const drag = (e: React.PointerEvent) => {
  if (e.button === 0) void layout("drag", 0);
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const encode = (png: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(png);
  });
const prefs = "cross:capture:";
const pref = (name: string, fallback: string) =>
  localStorage.getItem(prefs + name) ?? fallback;

function AnnotationTitle({
  screen,
  disabled,
  children,
}: {
  screen: number;
  disabled: boolean;
  children?: ReactNode;
}) {
  const [maximized, setMaximized] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [error, report] = useState("");
  const press = useRef<{ x: number; y: number }>();
  const label = maximized ? "还原标注窗口" : "最大化标注窗口";
  const toggle = async () => {
    if (disabled || resizing) return;
    setResizing(true);
    report("");
    try {
      await layout(maximized ? "edit-restore" : "edit-maximize", screen);
      setMaximized(!maximized);
    } catch (e) {
      report(message(e));
    } finally {
      setResizing(false);
    }
  };
  return (
    <>
      <strong
        data-maximized={maximized}
        title={maximized ? "双击还原窗口" : "拖动窗口或双击最大化"}
        onDoubleClick={() => void toggle()}
        onPointerDown={(e) => {
          if (!maximized && !disabled && !resizing && e.button === 0) {
            e.currentTarget.setPointerCapture(e.pointerId);
            press.current = { x: e.clientX, y: e.clientY };
          }
        }}
        onPointerMove={(e) => {
          // Starting the native drag on pointerdown swallows the double click.
          const at = press.current;
          if (!at || !(e.buttons & 1)) return;
          if (Math.hypot(e.clientX - at.x, e.clientY - at.y) < 4) return;
          press.current = undefined;
          void layout("drag", screen).catch((e) => report(message(e)));
        }}
        onLostPointerCapture={() => (press.current = undefined)}
      >
        <Icon name="shutter" />
        截图标注
      </strong>
      {children}
      {error && <span role="alert">{error}</span>}
      <button
        className="edit-size"
        title={label}
        aria-label={label}
        disabled={disabled || resizing}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void toggle()}
      >
        <Icon name={maximized ? "restore" : "maximize"} />
      </button>
    </>
  );
}

// Preserve the original grid and tab order of host-provided settings.
function OptionGroup({ children, ...props }: ComponentProps<"div">) {
  return useContext(IndependentCapture) ? (
    <div {...props}>{children}</div>
  ) : (
    <>{children}</>
  );
}
function Studio({ info }: { info: Info }) {
  const themeControl = useCaptureTheme(info.independent === true);
  const windowSelection = useWindowSelection(info.platform === "macos");
  const [view, setView] = useState<View>("bar"),
    [screen, display] = useState(0);
  const [toolbarPhase, setToolbarPhase] = useState<CaptureToolbarPhase>("bar");
  const viewRef = useRef(view);
  const phaseRef = useRef(toolbarPhase);
  viewRef.current = view;
  phaseRef.current = toolbarPhase;
  const show = (next: View) => {
    const currentView = viewRef.current;
    const phase = phaseRef.current;
    if (next === "options") {
      if (currentView !== "bar" && currentView !== "options") setView("bar");
      setToolbarPhase((current) =>
        current === "options" || current === "measuring" ? current : "measuring",
      );
      return;
    }
    if (next === "bar") {
      if (
        currentView === "options" ||
        phase === "options" ||
        phase === "measuring" ||
        phase === "closing"
      ) {
        setToolbarPhase(phase === "measuring" ? "bar" : "closing");
        if (phase === "measuring") setView("bar");
        return;
      }
      setToolbarPhase("bar");
      setView("bar");
      return;
    }
    setToolbarPhase("bar");
    setView(next);
  };
  const [quick, setQuick] = useState(Boolean(info.quick && info.independent));
  const [starting, setStarting] = useState(quick);
  const [quickShortcut, bindQuick] = useState(info.quickShortcut ?? "");
  const [copyFirst, setCopyFirst] = useState(
    pref("copyFirst", "false") === "true",
  );
  const [copied, setCopied] = useState(false);
  const [mode, choose] = useState<Mode>(() => {
    const m = pref("mode", "region");
    return m === "window" || m === "full" ? m : "region";
  });
  const [delay, time] = useState(
    () => [3, 5, 10].find((n) => n === +pref("delay", "0")) ?? 0,
  );
  const [hide, hideOwner] = useState(pref("hide", "false") === "true");
  const [remember, keep] = useState(pref("remember", "true") === "true");
  const [cursor, pointer] = useState(pref("cursor", "false") === "true");
  const [binding, setBinding] = useState(false);
  const [shortcut, bind] = useState(info.shortcut);
  const [target, output] = useState(info.destination ? "origin" : "clipboard");
  const [after, chooseAfter] = useState<string>(() => {
    const saved = pref(
      "after",
      pref("thumbnail", "true") === "false" ? "output" : "thumb",
    );
    return saved === "edit" || saved === "output" ? saved : "thumb";
  });
  const preview = quick || after === "thumb";
  const [hovered, hover] = useState(false);
  const [focused, focus] = useState(false);
  const paused = hovered || focused;
  const [source, setImage] = useState<Blob>(),
    [resource, setResource] = useState<{ source: Blob; url: string }>();
  const url = resource && resource.source === source ? resource.url : "";
  const [busy, working] = useState(false),
    lock = useRef(false);
  const [error, report] = useState("");
  const [seconds, count] = useState(5);
  const [ticket, setTicket] = useState("");
  useEffect(() => {
    setTicket("");
    if (info.independent || !source || view !== "thumb" || !preview) return;
    let live = true;
    const id = crypto.randomUUID();
    void encode(source)
      .then((data) =>
        live
          ? invoke("workbench_capture_stage", { ticket: id, data })
          : undefined,
      )
      .then(() => {
        if (live) setTicket(id);
      })
      .catch((e) => {
        if (live) report(message(e));
      });
    return () => {
      live = false;
    };
  }, [source, view, preview, info.independent]);
  const labels: Record<string, string> = {
    origin: info.destination ?? "",
    clipboard: "剪贴板",
    desktop: "桌面",
    save: "另存为…",
  };
  const linux = info.platform === "linux";
  const screenLabels = info.screens.map((s, i) =>
    [i + 1, s.name, s.size.width + "×" + s.size.height]
      .filter(Boolean)
      .join(" · "),
  );
  useEffect(() => {
    if (!source) {
      setResource(undefined);
      return;
    }
    const u = URL.createObjectURL(source);
    setResource({ source, url: u });
    return () => URL.revokeObjectURL(u);
  }, [source]);
  const [revision, refresh] = useState(0);
  const ready =
    !starting && (view === "bar" || view === "options" || Boolean(url));
  const optionsMounted = captureOptionsMounted(toolbarPhase);
  const optionsMeasuring = captureOptionsMeasuring(toolbarPhase);
  const optionsChrome = captureToolbarShowsOptions(toolbarPhase);
  const laidOutOptionsHeight = useRef(0);
  const laidOutOptionsBody = useRef(0);
  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) => {
        if (gone) return;
        return listen("capture:request-close", () => {
          if (
            !window.dispatchEvent(
              new CustomEvent("capture:request-close", { cancelable: true }),
            )
          ) {
            return;
          }
          close();
        });
      })
      .then((unlisten) => {
        if (!unlisten) return;
        if (gone) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      gone = true;
      stop?.();
    };
  }, []);
  // Annotation/region/thumb geometry must not re-run when export errors change;
  // re-applying "edit" would clear the maximize restore frame.
  useLayoutEffect(() => {
    if (!ready || view === "bar" || view === "options") return;
    let cancelled = false;
    void layout(view, screen).catch((e) => {
      if (cancelled) return;
      report(message(e));
      if (screen) display(0);
      else {
        setQuick(false);
        setImage(undefined);
        show("options");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [view, screen, ready, revision]);
  useLayoutEffect(() => {
    if (!ready || (view !== "bar" && view !== "options")) return;
    let cancelled = false;
    const fail = (e: unknown) => {
      if (cancelled) return;
      report(message(e));
      if (screen) display(0);
      else if (toolbarPhase === "measuring") setToolbarPhase("bar");
      else if (view !== "options" && toolbarPhase !== "closing") {
        setQuick(false);
        setImage(undefined);
        show("options");
      } else close();
    };
    if (toolbarPhase === "measuring") {
      const height = measureCaptureOptionsHeight();
      void layout("options", screen, height)
        .then(() => {
          if (cancelled) return;
          laidOutOptionsHeight.current = height;
          const measured = document.querySelector(
            "main.studio > .options, main.studio > .cross-screen-access",
          );
          if (measured instanceof HTMLElement) {
            const previous = measured.style.cssText;
            measured.style.flex = "0 0 auto";
            measured.style.height = "max-content";
            measured.style.maxHeight = "none";
            measured.style.overflow = "visible";
            laidOutOptionsBody.current = measured.getBoundingClientRect().height;
            measured.style.cssText = previous;
          } else laidOutOptionsBody.current = 0;
          setToolbarPhase("options");
          setView("options");
        })
        .catch(fail);
      return () => {
        cancelled = true;
      };
    }
    if (toolbarPhase === "closing") {
      void layout("bar", screen)
        .then(() => {
          if (cancelled) return;
          laidOutOptionsHeight.current = 0;
          laidOutOptionsBody.current = 0;
          setToolbarPhase("bar");
          setView("bar");
        })
        .catch(fail);
      return () => {
        cancelled = true;
      };
    }
    if (toolbarPhase === "bar") {
      void layout("bar", screen).catch(fail);
      return () => {
        cancelled = true;
      };
    }
    const height = measureCaptureOptionsHeight();
    if (!captureOptionsHeightChanged(laidOutOptionsHeight.current, height)) {
      return () => {
        cancelled = true;
      };
    }
    const body = document.querySelector(
      "main.studio > .options, main.studio > .cross-screen-access",
    );
    const previous = body instanceof HTMLElement ? body.style.cssText : "";
    const lock = laidOutOptionsBody.current;
    if (body instanceof HTMLElement && lock > 0) {
      body.style.flex = "0 0 auto";
      body.style.height = `${lock}px`;
      body.style.maxHeight = `${lock}px`;
      body.style.overflow = "hidden";
    }
    void layout("options", screen, height)
      .then(() => {
        if (body instanceof HTMLElement) {
          body.style.cssText = previous;
          const cssText = body.style.cssText;
          body.style.flex = "0 0 auto";
          body.style.height = "max-content";
          body.style.maxHeight = "none";
          body.style.overflow = "visible";
          laidOutOptionsBody.current = body.getBoundingClientRect().height;
          body.style.cssText = cssText;
        }
        if (cancelled) return;
        laidOutOptionsHeight.current = height;
      })
      .catch((e) => {
        if (body instanceof HTMLElement) body.style.cssText = previous;
        fail(e);
      });
    return () => {
      cancelled = true;
    };
  }, [view, screen, ready, revision, error, mode, binding, toolbarPhase]);
  useEffect(() => {
    if (!ready || toolbarPhase !== "options") return;
    const body = document.querySelector(
      "main.studio > .options, main.studio > .cross-screen-access",
    );
    if (!(body instanceof HTMLElement)) return;
    const unconstrainedBody = () => {
      const previous = body.style.cssText;
      body.style.flex = "0 0 auto";
      body.style.height = "max-content";
      body.style.maxHeight = "none";
      body.style.overflow = "visible";
      const next = body.getBoundingClientRect().height;
      body.style.cssText = previous;
      return next;
    };
    let last = measureCaptureOptionsHeight();
    let lastBody = unconstrainedBody();
    let pending = false;
    const restore = (cssText: string) => {
      body.style.cssText = cssText;
      lastBody = unconstrainedBody();
    };
    const sync = () => {
      if (pending) return;
      const height = measureCaptureOptionsHeight();
      if (!captureOptionsHeightChanged(last, height)) return;
      pending = true;
      const previous = body.style.cssText;
      body.style.flex = "0 0 auto";
      body.style.height = `${lastBody}px`;
      body.style.maxHeight = `${lastBody}px`;
      body.style.overflow = "hidden";
      void layout("options", screen, height)
        .then(() => {
          last = height;
          laidOutOptionsHeight.current = height;
          restore(previous);
        })
        .catch((e) => {
          restore(previous);
          report(message(e));
        })
        .finally(() => {
          pending = false;
        });
    };
    const observer = new ResizeObserver(sync);
    observer.observe(body);
    for (const child of body.children) observer.observe(child);
    return () => observer.disconnect();
  }, [ready, toolbarPhase, screen, error, mode, binding]);
  useEffect(() => {
    for (const [k, v] of Object.entries({
      delay,
      mode,
      hide,
      remember,
      cursor,
      after,
      copyFirst,
    }))
      localStorage.setItem(prefs + k, String(v));
  }, [delay, mode, hide, remember, cursor, after, copyFirst]);
  const write = useCallback(
    async (png: Blob, to: string, direct = false, keepPreview = false) => {
      if (lock.current) return;
      lock.current = true;
      working(true);
      report("");
      try {
        if (png.size > 16 * 1024 * 1024)
          throw Error("截图超过 16 MiB，请裁剪后保存。");
        const data = await encode(png);
        await invoke("workbench_capture_output", { target: to, data });
        // A successful terminal write owns the lock until the window is gone.
        // In particular, do not re-arm an expired countdown while closing.
        if (!keepPreview) {
          if (to !== "origin") close();
          return;
        }
        setCopied(true);
      } catch (e) {
        report(message(e));
        if (direct) setImage(png);
        show("edit");
      }
      lock.current = false;
      working(false);
    },
    [],
  );
  const scope = useRef<Scope | true>();
  const [stitching, prepareStitch] = useState(false);
  const done = (png: Blob, area?: Scope | true, action?: RegionAction) => {
    if (lock.current) return;
    scope.current = area;
    prepareStitch(action === "stitch");
    const flow =
      action === "stitch" ? "edit" : (action ?? (quick ? "thumb" : after));
    if (flow === "edit" || flow === "thumb") {
      setImage(png);
      count(5);
      hover(false);
      focus(false);
      show(flow);
      if (flow === "thumb" && target === "clipboard" && (copyFirst || quick))
        void write(png, "clipboard", false, true);
    } else void write(png, flow === "output" ? target : flow, true);
  };
  const activeMode = quick ? "region" : mode;
  const screenPNG = async (request: Mode, seconds: number, deferShow = false) =>
    new Blob(
      [
        await invoke<ArrayBuffer>("workbench_capture", {
          mode: request === "window" ? windowSelection.mode : "full",
          deferShow,
          screen,
          cursor,
          hide: !info.independent && hide,
          delay:
            request === "window" && info.platform !== "macos"
              ? Math.max(3, seconds)
              : seconds,
        }),
      ],
      { type: "image/png" },
    );
  const capture = async (request: Mode | "paste" = activeMode) => {
    if (lock.current) return;
    working(true);
    lock.current = true;
    report("");
    try {
      const blob =
        request === "paste"
          ? await readClipboardPng()
          : await screenPNG(request, quick ? 0 : delay, true);
      if (!blob.size) throw Error("未取得截图");
      lock.current = false;
      setCopied(false);
      if (request === "region") {
        setImage(blob);
        show("region");
      } else done(blob, request === "paste" ? undefined : true);
    } catch (e) {
      if (quick && e === "CROSS_SCREEN_PICKER_CANCELLED") {
        close();
        return;
      }
      lock.current = false;
      setImage(undefined);
      refresh((n) => n + 1);
      if (e === "CROSS_SCREEN_PICKER_CANCELLED") {
        show("bar");
        return;
      }
      setQuick(false);
      report(message(e));
      show("options");
    } finally {
      if (!lock.current) working(false);
      if (starting && !lock.current) setStarting(false);
    }
  };
  // A delayed effect can still see starting=true after the first frame has
  // released the capture lock. Consume the hotkey request before awaiting it.
  const pendingLaunch = useRef(quick);
  useEffect(() => {
    if (!pendingLaunch.current) return;
    pendingLaunch.current = false;
    void capture();
  });
  const back = () => {
    if (lock.current) return;
    setQuick(false);
    setCopied(false);
    report("");
    setImage(undefined);
    show("bar");
  };
  useEffect(() => {
    if (view !== "thumb" || paused || !source || busy) return;
    if (seconds === 0) {
      if (copied) close();
      else void write(source, target);
      return;
    }
    const id = setTimeout(() => count((n) => n - 1), 1000);
    return () => clearTimeout(id);
  }, [view, paused, busy, seconds, source, target, write, copied]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (busy || e.isComposing || e.defaultPrevented || view === "edit")
        return;
      if (
        view === "thumb" &&
        (e.metaKey || e.ctrlKey) &&
        source &&
        ["c", "s"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        void write(source, e.key.toLowerCase() === "c" ? "clipboard" : "save");
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (optionsChrome) show("bar");
        else {
          lock.current = true;
          close();
        }
        return;
      }
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,select,button")
      )
        return;
      if (e.key === "Enter" && view !== "region") {
        if (view === "thumb" && copied) close();
        else if (view === "thumb" && source) void write(source, target);
        else void capture();
      }
    };
    const paste = (e: ClipboardEvent) => {
      if (view !== "bar" && view !== "options") return;
      const png = Array.from(e.clipboardData?.files ?? []).find(
        (f) => f.type === "image/png",
      );
      if (png && !busy) {
        e.preventDefault();
        done(png);
      }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("paste", paste);
    };
  });
  const dismiss = (onClose: () => void = close, disabled = busy) => (
    <button
      aria-label={view === "thumb" && copied ? "关闭缩略图" : "取消截屏"}
      className="dismiss"
      title={view === "thumb" && copied ? "关闭缩略图 (Esc)" : "取消截屏 (Esc)"}
      disabled={disabled}
      onClick={onClose}
    >
      <Icon name="close" />
    </button>
  );
  if (starting) return null;
  if (view === "region")
    return url ? (
      <Region
        url={url}
        quick={quick}
        remember={!quick && remember}
        finish={done}
        back={back}
      />
    ) : null;
  if (view === "edit")
    return (
      <main className="edit">
        {url && (
          <Annotator
            key={url}
            close={close}
            header={(onClose, disabled, controls) => (
              <header>
                <AnnotationTitle
                  screen={screen}
                  disabled={disabled || !controls}
                >
                  {controls}
                </AnnotationTitle>
                {dismiss(onClose, disabled)}
              </header>
            )}
            url={url}
            target={target}
            busy={busy}
            error={error}
            stitching={stitching}
            delay={Math.max(delay, 3)}
            extend={
              scope.current
                ? async (scene, seconds) =>
                    nextPart(
                      scene,
                      await screenPNG(activeMode, seconds),
                      scope.current === true ? undefined : scope.current,
                    )
                : undefined
            }
            save={write}
            back={back}
            retake={() => void capture()}
          />
        )}
      </main>
    );
  if (view === "thumb")
    return (
      <main
        className={view}
        onMouseEnter={() => hover(true)}
        onMouseLeave={() => hover(false)}
        onFocus={info.independent ? () => focus(true) : undefined}
        onBlur={info.independent ? () => focus(false) : undefined}
      >
        <header>
          <strong onPointerDown={drag} data-copied={copied}>
            <Icon name={copied ? "check" : paused ? "pen" : "clock"} />
            {busy
              ? "处理中…"
              : copied
                ? paused
                  ? "已复制 · 点击图片标注"
                  : "已复制 · " + seconds + " 秒后关闭"
                : paused
                  ? ticket
                    ? "点击图片标注 · 拖放送出"
                    : "点击图片标注"
                  : seconds + " 秒后 · " + labels[target]}
          </strong>
          {dismiss()}
        </header>
        <button
          className="image"
          disabled={busy}
          title="查看和标注截图"
          onClick={() => show("edit")}
        >
          {url && (
            <img
              src={url}
              alt="截图预览"
              draggable={Boolean(ticket)}
              onDragStart={(event) => {
                if (!ticket) {
                  event.preventDefault();
                  return;
                }
                hover(true);
                event.dataTransfer.clearData();
                event.dataTransfer.setData(SCREENSHOT_DRAG_TYPE, ticket);
                event.dataTransfer.effectAllowed = "copy";
              }}
              onDragEnd={() => {
                hover(true);
                show("edit");
              }}
            />
          )}
        </button>
        {error && <div role="alert">{error}</div>}
        <footer>
          <button onClick={back} disabled={busy} title="返回工具栏">
            <Icon name="back" />
            返回工具栏
          </button>
          <button onClick={() => void capture()} disabled={busy}>
            <Icon name="retake" />
            重截
          </button>
          {(["clipboard", "save", target] as const)
            .filter(
              (to, index, all) =>
                all.lastIndexOf(to) === index &&
                !(copied && to === "clipboard"),
            )
            .map((to) => (
              <button
                key={to}
                className={to === target ? "primary" : undefined}
                title={to === "desktop" ? "保存到桌面" : undefined}
                disabled={busy || !source}
                onClick={() => source && void write(source, to)}
              >
                <Icon name={to === "clipboard" ? "copy" : "save"} />
                {to === "origin"
                  ? "送回"
                  : to === "clipboard"
                    ? "复制"
                    : to === "save"
                      ? "另存为"
                      : "保存"}
              </button>
            ))}
        </footer>
      </main>
    );
  const shortcuts = info.shortcutApp ? (
    <button
      type="button"
      title="在 Cross Capture 的选项中设置全局快捷键"
      onClick={() => {
        void invoke("workbench_launch_capture_tool")
          .then(close)
          .catch((e) => report(message(e)));
      }}
    >
      在独立截屏中设置快捷键…
    </button>
  ) : (
    <>
      <ShortcutField
        pending={binding}
        wait={setBinding}
        other={quickShortcut}
        shortcut={shortcut}
        mac={info.platform === "macos"}
        report={report}
        onChange={bind}
      />
      <ShortcutField
        pending={binding}
        wait={setBinding}
        quick
        other={shortcut}
        shortcut={quickShortcut}
        mac={info.platform === "macos"}
        report={report}
        onChange={bindQuick}
      />
    </>
  );
  return (
    <main className="studio">
      {optionsMounted && error === screenAccessRequired && (
        <ScreenAccess measure={optionsMeasuring} />
      )}
      {optionsMounted && error !== screenAccessRequired && (
        <section
          className={
            optionsMeasuring ? "options capture-options-measure" : "options"
          }
        >
          {themeControl}
          <OptionGroup
            className="capture-fields"
            data-multi={info.screens.length > 1}
          >
            <label>
              输出到
              <select value={target} onChange={(e) => output(e.target.value)}>
                {Object.entries(labels).map(
                  ([id, label]) =>
                    label && (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ),
                )}
              </select>
            </label>
            <label>
              延时
              <select value={delay} onChange={(e) => time(+e.target.value)}>
                {[0, 3, 5, 10].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + " 秒" : "立即"}
                  </option>
                ))}
              </select>
            </label>
            {info.screens.length > 1 && (
              <label>
                显示器
                <select
                  value={screen}
                  title={screenLabels[screen]}
                  onChange={(e) => display(+e.target.value)}
                >
                  {screenLabels.map((label, i) => (
                    <option key={i} value={i}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!info.independent && shortcuts}
            <label>
              截屏后
              <select
                value={after}
                onChange={(e) => chooseAfter(e.target.value)}
              >
                <option value="thumb">显示浮动缩略图</option>
                <option value="edit">直接标注</option>
                <option value="output">直接输出</option>
              </select>
            </label>
          </OptionGroup>
          {info.independent && <div className="capture-keys">{shortcuts}</div>}
          <OptionGroup className="capture-toggles">
            {preview && target === "clipboard" && (
              <label>
                <input
                  type="checkbox"
                  checked={copyFirst}
                  onChange={(e) => setCopyFirst(e.target.checked)}
                />
                立即复制并显示缩略图
              </label>
            )}
            {!info.independent && (
              <label>
                <input
                  type="checkbox"
                  checked={hide}
                  onChange={(e) => hideOwner(e.target.checked)}
                />
                隐藏来源窗口
              </label>
            )}
            {mode === "window" && windowSelection.option ? (
              windowSelection.option
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => keep(e.target.checked)}
                />
                记住选区
              </label>
            )}
            {!linux && (
              <label>
                <input
                  type="checkbox"
                  checked={cursor}
                  onChange={(e) => pointer(e.target.checked)}
                />
                包含鼠标指针
              </label>
            )}
          </OptionGroup>
          <OptionGroup className="capture-hint">
            <button onClick={() => void capture("paste")} disabled={busy}>
              <Icon name="paste" />
              读取剪贴板图片
            </button>
            <span role="status" data-error={!!error}>
              {error ||
                (mode === "window" && windowSelection.hint) ||
                (linux
                  ? "Wayland 下由桌面授权并选择目标"
                  : mode === "window" && info.platform === "windows"
                    ? "至少延时 3 秒，请切到目标窗口"
                    : info.platform === "macos"
                      ? "未授权时由系统选屏或选窗 · Esc 取消"
                      : "Esc 取消 · Enter 截屏")}
            </span>
          </OptionGroup>
        </section>
      )}
      <div className="bar">
        <span className="grip" title="移动截屏工具栏" onPointerDown={drag}>
          ⠿
        </span>
        {dismiss()}
        <div role="group" aria-label="截屏方式">
          {(Object.keys(modes) as Mode[]).map((m) => (
            <button
              key={m}
              disabled={busy}
              aria-pressed={mode === m}
              title={[
                optionsChrome
                  ? "仅切换方式，点「截屏」开始"
                  : "直接开始" + modes[m] + "截屏",
                m === "window" && windowSelection.hint,
              ]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => {
                if (lock.current) return;
                choose(m);
                // Pass the clicked mode through both acquisition and cropping,
                // before React has committed the new toolbar selection.
                if (!optionsChrome) void capture(m);
              }}
            >
              <Icon name={m} />
              <span>{modes[m]}</span>
            </button>
          ))}
        </div>
        <button
          aria-expanded={optionsChrome}
          disabled={busy || captureToolbarBusy(toolbarPhase)}
          title="调整截屏方式和输出选项"
          onClick={() => {
            report("");
            show(optionsChrome ? "bar" : "options");
          }}
        >
          <Icon name="more" />
          <span>选项</span>
        </button>
        <button
          className="primary"
          disabled={busy}
          title={"使用当前设置开始" + modes[mode] + "截屏 (Enter)"}
          onClick={() => void capture()}
        >
          <Icon name="shutter" />
          {busy ? "处理中…" : "截屏"}
        </button>
      </div>
    </main>
  );
}
const root = createRoot(document.getElementById("root")!);
invoke<Info>("workbench_capture_info")
  .then((info) => {
    if (info.independent) document.title = "Cross Capture";
    applyCaptureAppearance(info.independent ? undefined : info.appearance);
    root.render(
      <CaptureAppName.Provider
        value={info.captureApp ? "Cross Capture" : "Cross"}
      >
        <IndependentCapture.Provider value={info.independent === true}>
          <Studio info={info} />
        </IndependentCapture.Provider>
      </CaptureAppName.Provider>,
    );
  })
  .catch((e) => {
    root.render(<button onClick={close}>{message(e)} · 关闭</button>);
    void layout("bar", 0);
  });
