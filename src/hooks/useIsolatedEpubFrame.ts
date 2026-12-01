import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { epubFrameType, type EpubFrameCommand, type EpubFrameEvent } from "../lib/epub-frame-protocol";

function isFrameEvent(value: unknown): value is EpubFrameEvent {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  if (value.type === "ready" || value.type === "scroll") {
    return "top" in value && typeof value.top === "number" && Number.isFinite(value.top) && value.top >= 0;
  }
  if (value.type === "link") {
    return "href" in value && typeof value.href === "string" && value.href.length <= 8192 &&
      "note" in value && typeof value.note === "boolean";
  }
  return value.type === "key" && "action" in value && typeof value.action === "string" &&
    ["find", "chapter", "escape", "previous", "next", "previous-match", "next-match"].includes(value.action);
}

/** The packaged page establishes a private port. All chapter events use it. */
export function useIsolatedEpubFrame(
  enabled: boolean,
  receive: (event: EpubFrameEvent) => void,
) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [token] = useState(() => crypto.randomUUID());
  const [connected, setConnected] = useState(false);
  const port = useRef<MessagePort>();
  const revision = useRef(0);
  const latest = useRef(receive);
  useLayoutEffect(() => { latest.current = receive; });
  useLayoutEffect(() => {
    if (!enabled) return;
    const connect = (event: MessageEvent) => {
      const target = iframe.current?.contentWindow;
      if (port.current || !target || event.source !== target || event.origin !== "null" ||
        event.data?.type !== epubFrameType || event.data?.token !== token) return;
      const channel = new MessageChannel();
      port.current = channel.port1;
      channel.port1.onmessage = ({ data }) => {
        if (port.current === channel.port1 && data?.revision === revision.current && isFrameEvent(data.event)) latest.current(data.event);
      };
      target.postMessage({ type: epubFrameType, token }, "*", [channel.port2]);
      setConnected(true);
    };
    window.addEventListener("message", connect);
    return () => {
      window.removeEventListener("message", connect);
      port.current?.close();
      port.current = undefined;
      setConnected(false);
    };
  }, [enabled, token]);
  const send = useCallback((command: EpubFrameCommand) => {
    if (!port.current) return;
    if (command.type === "render") revision.current++;
    port.current.postMessage({ revision: revision.current, command });
  }, []);
  return { iframe, src: `${import.meta.env.BASE_URL}epub-frame.html#${token}`, connected, send };
}
