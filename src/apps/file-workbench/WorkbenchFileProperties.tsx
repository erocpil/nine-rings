import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DocumentInfoCard, type DocumentInfoCardProps } from "../../components/DocumentInfoCard";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { copyToClipboard } from "../../lib/clipboard";
import { formatDocumentInfoText } from "../../lib/document-info";
import { SELECT_FOCUSED_CONTENT_EVENT } from "../../lib/shortcuts";
import { watchWindowHoverDismiss } from "../../lib/window-hover-lifecycle";

type Target = { id: string; anchor: HTMLElement; mode: "hover" | "select" | "click" };

export function useWorkbenchFileProperties() {
  const [target, setTarget] = useState<Target | null>(null);
  const [record, setRecord] = useState<{ id: string; info: DocumentInfoCardProps }>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const cancelTimer = useCallback(() => clearTimeout(timer.current), []);
  const close = useCallback(() => { cancelTimer(); setTarget(null); }, [cancelTimer]);
  useEffect(() => watchWindowHoverDismiss(close), [close]);
  useEffect(() => cancelTimer, [cancelTimer]);

  const hover = (id: string, anchor: HTMLElement) => {
    cancelTimer();
    if (target && target.mode !== "hover") return;
    timer.current = setTimeout(() => {
      if (anchor.isConnected && anchor.matches(":hover")) setTarget({ id, anchor, mode: "hover" });
    }, 160);
  };
  const leave = () => {
    cancelTimer();
    timer.current = setTimeout(() => setTarget(current => current?.mode === "hover" ? null : current), 230);
  };
  const toggle = (id: string, anchor: HTMLElement) => {
    cancelTimer();
    setTarget(current => current?.anchor === anchor && current.mode !== "hover" ? null : { id, anchor, mode: "click" });
  };
  const hold = () => {
    cancelTimer();
    setTarget(current => current?.mode === "hover" ? { ...current, mode: "select" } : current);
  };
  const publish = useCallback((id: string, info: DocumentInfoCardProps) => setRecord({ id, info }), []);
  const dismissHover = () => {
    cancelTimer();
    setTarget(current => current?.mode === "hover" ? null : current);
  };
  return { target, info: target && record?.id === target.id ? record.info : undefined, hover, leave, toggle, hold, close, dismissHover, cancelTimer, publish };
}

export function WorkbenchFileProperties({ target, info, title, close, leave, keep, hold }: {
  target: Target;
  info?: DocumentInfoCardProps;
  title: string;
  close(): void;
  leave(): void;
  keep(): void;
  hold(): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const [status, setStatus] = useState("");
  const { anchor, mode } = target;

  useLayoutEffect(() => {
    const surface = panel.current;
    if (!surface) return;
    const place = () => {
      if (!anchor.isConnected || !anchor.getClientRects().length) { close(); return; }
      const rect = anchor.getBoundingClientRect();
      const { width, height } = surface.getBoundingClientRect();
      const below = rect.bottom + 4;
      const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 4);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      setPosition(current => current?.left === left && current.top === top ? current : { left, top });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(surface);
    window.addEventListener("resize", place);
    const scroll = (event: Event) => {
      if (event.target === document || event.target instanceof Element && event.target.contains(anchor)) {
        if (mode === "hover") close();
        else place();
      }
    };
    document.addEventListener("scroll", scroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [anchor, close, mode]);

  useLayoutEffect(() => {
    if (mode === "click") panel.current?.focus({ preventScroll: true });
  }, [anchor, mode]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || panel.current?.contains(event.target)) return;
      if (mode === "hover" || !anchor.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      if (mode !== "hover" && anchor.isConnected) anchor.focus({ preventScroll: true });
    };
    const surface = panel.current;
    const selectAll = () => {
      if (!surface) return;
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(surface.querySelector(".document-info-card") ?? surface);
      selection?.removeAllRanges();
      selection?.addRange(range);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    surface?.addEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      surface?.removeEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
    };
  }, [anchor, close, mode]);

  const copy = async () => {
    if (!info) return;
    const selection = window.getSelection();
    const text = selection?.toString();
    try {
      await copyToClipboard(text && panel.current?.contains(selection?.anchorNode ?? null)
        ? text
        : formatDocumentInfoText({ ...info, contentBytes: info.contentBytes ?? 0 }), { reportFailure: true });
      setStatus("已复制");
    } catch { setStatus("复制失败"); }
  };

  return createPortal(
    <div className="workbench-document-properties" ref={panel} role={mode === "click" ? "dialog" : "region"} aria-label={`${title} 的文档属性`} tabIndex={-1}
      style={position ?? { visibility: "hidden" }}
      onPointerEnter={keep} onPointerLeave={leave} onPointerDown={hold}>
      {info ? <DocumentInfoCard {...info} role="presentation" /> : <p role="status">正在读取文档属性…</p>}
      <div className="workbench-document-properties-actions">
        <span role="status">{status}</span>
        <button type="button" className="btn-icon" aria-label="复制文档属性" title="复制选中文字或全部属性"
          disabled={!info} onPointerDown={event => event.preventDefault()} onClick={() => void copy()}><ToolbarIcon name="copy" /></button>
        <button type="button" className="btn-icon" aria-label="关闭文档属性" onClick={() => { close(); anchor.focus({ preventScroll: true }); }}><ToolbarIcon name="close" /></button>
      </div>
    </div>, document.body,
  );
}
