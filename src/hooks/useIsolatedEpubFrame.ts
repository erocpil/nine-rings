import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { MAX_SPEECH_LENGTH, epubFrameType, type EpubFrameCommand, type EpubFrameEvent } from "../lib/epub-frame-protocol";

function isSelection(value: unknown) {
  if (value === null) return true;
  if (!value || typeof value !== "object" || !("anchor" in value)) return false;
  const anchor = value.anchor;
  if (!anchor || typeof anchor !== "object" ||
    !("start" in anchor && "end" in anchor && "exact" in anchor && "prefix" in anchor && "suffix" in anchor)) return false;
  if (typeof anchor.start !== "number" || !Number.isSafeInteger(anchor.start) || anchor.start < 0 ||
    typeof anchor.end !== "number" || !Number.isSafeInteger(anchor.end) || typeof anchor.exact !== "string" ||
    anchor.exact.length === 0 || anchor.end !== anchor.start + anchor.exact.length ||
    typeof anchor.prefix !== "string" || anchor.prefix.length > 32 ||
    typeof anchor.suffix !== "string" || anchor.suffix.length > 32) return false;
  const boundary = "lineMergeBoundary" in value ? value.lineMergeBoundary : undefined;
  return boundary === undefined || Boolean(boundary && typeof boundary === "object" &&
    "left" in boundary && typeof boundary.left === "string" && boundary.left.length <= 48 &&
    "right" in boundary && typeof boundary.right === "string" && boundary.right.length <= 48);
}

function isFrameEvent(value: unknown): value is EpubFrameEvent {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  if (value.type === "ready" || value.type === "scroll") {
    if ("pagination" in value && value.pagination !== undefined) {
      const pages = value.pagination;
      if (!pages || typeof pages !== "object" || !("page" in pages && "count" in pages) ||
        typeof pages.count !== "number" || !Number.isSafeInteger(pages.count) || pages.count < 1 || pages.count > 1e6 ||
        typeof pages.page !== "number" || !Number.isSafeInteger(pages.page) || pages.page < 1 || pages.page > pages.count) return false;
    }
    if ("textOffset" in value && value.textOffset !== undefined && (typeof value.textOffset !== "number" ||
      !Number.isSafeInteger(value.textOffset) || value.textOffset < 0 || value.textOffset > 1e8)) return false;
    return "top" in value && typeof value.top === "number" && Number.isFinite(value.top) && value.top >= 0 &&
      "progress" in value && typeof value.progress === "number" && value.progress >= 0 && value.progress <= 1;
  }
  if (value.type === "sentence") {
    if (!("request" in value && typeof value.request === "number" && Number.isSafeInteger(value.request) &&
      value.request > 0 && "sentence" in value)) return false;
    const sentence = value.sentence;
    return sentence === null || Boolean(sentence && typeof sentence === "object" &&
      "text" in sentence && typeof sentence.text === "string" && sentence.text.length > 0 &&
      sentence.text.length <= MAX_SPEECH_LENGTH && "percent" in sentence && typeof sentence.percent === "number" &&
      Number.isInteger(sentence.percent) && sentence.percent >= 0 && sentence.percent <= 100);
  }
  if (value.type === "selection") return "selection" in value && isSelection(value.selection);
  if (value.type === "highlight") return "id" in value && typeof value.id === "string" && value.id.length <= 128;
  if (value.type === "gesture") return "action" in value &&
    (value.action === "tap" || value.action === "swipe-left" || value.action === "swipe-right");
  if (value.type === "link") {
    return "href" in value && typeof value.href === "string" && value.href.length <= 8192 &&
      "note" in value && typeof value.note === "boolean";
  }
  return value.type === "key" && "action" in value && typeof value.action === "string" &&
    ["find", "chapter", "escape", "previous", "next", "previous-match", "next-match", "previous-page", "next-page"].includes(value.action);
}

/** The packaged page establishes a private port. All chapter events use it. */
export function useIsolatedEpubFrame(
  enabled: boolean,
  receive: (event: EpubFrameEvent) => void,
) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [connected, setConnected] = useState(false);
  const port = useRef<MessagePort>();
  const revision = useRef(0);
  const latest = useRef(receive);
  useLayoutEffect(() => { latest.current = receive; });
  useLayoutEffect(() => {
    if (!enabled) return;
    let probe = 0;
    let resume: number | undefined;
    let deadline: number | undefined;
    const connect = (event: MessageEvent) => {
      const target = iframe.current?.contentWindow;
      if (port.current || !target || event.source !== target || event.origin !== "null" ||
        event.data?.type !== epubFrameType || event.data?.token !== token) return;
      const channel = new MessageChannel();
      port.current = channel.port1;
      channel.port1.onmessage = ({ data }) => {
        if (port.current === channel.port1 && data?.pong === probe) {
          window.clearTimeout(deadline);
          return;
        }
        if (port.current === channel.port1 && data?.revision === revision.current && isFrameEvent(data.event)) latest.current(data.event);
      };
      target.postMessage({ type: epubFrameType, token }, "*", [channel.port2]);
      setConnected(true);
    };
    const checkAfterResume = () => {
      if (document.visibilityState === "hidden") return;
      window.clearTimeout(resume);
      resume = window.setTimeout(() => {
        const request = ++probe;
        port.current?.postMessage({ revision: revision.current, command: { type: "ping", request } });
        window.clearTimeout(deadline);
        deadline = window.setTimeout(() => {
          setConnected(false);
          setToken(crypto.randomUUID());
        }, 800);
      }, 180);
    };
    window.addEventListener("message", connect);
    window.addEventListener("pageshow", checkAfterResume);
    document.addEventListener("visibilitychange", checkAfterResume);
    return () => {
      window.clearTimeout(resume);
      window.clearTimeout(deadline);
      window.removeEventListener("message", connect);
      window.removeEventListener("pageshow", checkAfterResume);
      document.removeEventListener("visibilitychange", checkAfterResume);
      port.current?.close();
      port.current = undefined;
      setConnected(false);
    };
  }, [enabled, token]);
  // Invalidate the outgoing frame immediately. A queued scroll can follow a
  // swipe in the same turn, before React sends the next chapter's render.
  const beginChapterChange = useCallback(() => { revision.current++; }, []);
  const send = useCallback((command: EpubFrameCommand) => {
    if (!port.current) return;
    if (command.type === "render") revision.current++;
    port.current.postMessage({ revision: revision.current, command });
  }, []);
  return { iframe, src: `${import.meta.env.BASE_URL}epub-frame.html#${token}`, connected, send, beginChapterChange };
}
