import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ToolbarIcon } from "./ToolbarIcon";

export function BlockCopyButton({ subject, label = `复制${subject}`, copy, className, style }: {
  subject: string;
  label?: string;
  copy(): Promise<void>;
  className?: string;
  style?: CSSProperties;
}) {
  const [feedback, setFeedback] = useState<"copied" | "failed">();
  const timer = useRef<number>();
  const attempt = useRef(0);
  useEffect(() => () => {
    attempt.current++;
    window.clearTimeout(timer.current);
  }, []);
  const run = async () => {
    const id = ++attempt.current;
    window.clearTimeout(timer.current);
    let result: "copied" | "failed";
    try { await copy(); result = "copied"; }
    catch { result = "failed"; }
    if (id !== attempt.current) return;
    setFeedback(result);
    timer.current = window.setTimeout(() => setFeedback(undefined), 2200);
  };
  return <button type="button" className={`block-copy-button${className ? ` ${className}` : ""}`} style={style}
    data-pdf-exclude contentEditable={false} title={label}
    aria-label={feedback === "copied" ? `${subject}已复制` : feedback === "failed" ? `复制${subject}失败` : label}
    onMouseDown={event => event.preventDefault()}
    onClick={event => { event.preventDefault(); event.stopPropagation(); void run(); }}>
    <ToolbarIcon name={feedback === "copied" ? "check" : feedback === "failed" ? "warning" : "copy"} />
  </button>;
}
