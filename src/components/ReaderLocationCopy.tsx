import { useLayoutEffect, useRef, useState } from "react";
import { copyToClipboard } from "../lib/clipboard";
import { ToolbarIcon } from "./ToolbarIcon";

export function ReaderLocationCopy({ text }: { text?: string }) {
  const [result, setResult] = useState<"copied" | "failed">();
  const operation = useRef<{ id: number; timer?: ReturnType<typeof setTimeout> }>({ id: 0 });
  useLayoutEffect(() => {
    const pending = operation.current;
    setResult(undefined);
    return () => {
      pending.id++;
      clearTimeout(pending.timer);
    };
  }, [text]);
  const copy = async () => {
    if (!text) return;
    clearTimeout(operation.current.timer);
    const request = ++operation.current.id;
    const status = await copyToClipboard(text, { reportFailure: true })
      .then(() => "copied" as const, () => "failed" as const);
    if (request !== operation.current.id) return;
    setResult(status);
    operation.current.timer = setTimeout(() => setResult(undefined), status === "copied" ? 1600 : 4000);
  };
  const label = result === "copied" ? "已复制阅读位置" : result === "failed" ? "复制失败，请重试" : "复制阅读位置";
  return (
    <button type="button" className="btn-icon reader-copy-position" disabled={!text}
      aria-label={label} title={text ? `${label}\n${text}` : label} data-result={result}
      onClick={() => void copy()}>
      <ToolbarIcon name={result === "copied" ? "check" : result === "failed" ? "warning" : "copy"} />
    </button>
  );
}
