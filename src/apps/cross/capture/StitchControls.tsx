import { useState } from "react";
import { maxHeight, maxTrim, type Candidate } from "./stitch";
import type { Scene } from "./scene";
import { CaptureIcon as Icon } from "./CaptureIcon";

export function StitchDelay({
  seconds,
  change,
  disabled,
}: {
  seconds: number;
  change: (n: number) => void;
  disabled: boolean;
}) {
  return (
    <select
      aria-label="接拍延时"
      title="工具隐藏后留给手动滚动的时间"
      disabled={disabled}
      value={seconds}
      onChange={(e) => change(+e.target.value)}
    >
      {[3, 5, 10].map((n) => (
        <option key={n} value={n}>
          {n} 秒
        </option>
      ))}
    </select>
  );
}

function Pixels({
  name,
  value,
  min = 0,
  max,
  change,
}: {
  name: string;
  value: number;
  min?: number;
  max: number;
  change: (n: number) => void;
}) {
  // Preserve a temporarily empty field while typing. Only valid integers
  // reach the preview, and blur restores the last valid value.
  const [draft, edit] = useState<string>();
  return (
    <input
      type="number"
      aria-label={name}
      min={min}
      max={max}
      value={draft ?? value}
      onBlur={() => edit(undefined)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onChange={(e) => {
        const n = e.target.valueAsNumber;
        edit(e.target.value);
        if (Number.isInteger(n) && n >= min && n <= max) change(n);
      }}
    />
  );
}

export function StitchControls({
  base,
  candidate,
  review,
  disabled,
  inspect,
  cancel,
  confirm,
  retry,
  more,
  seconds,
  change,
}: {
  base: Scene;
  candidate: Candidate;
  review: (c: Candidate) => void;
  disabled: boolean;
  inspect: () => void;
  cancel: () => void;
  confirm: (again: boolean) => void;
  retry: () => void;
  more?: string;
  seconds: number;
  change: (n: number) => void;
}) {
  const { suggestion, overlap, trim, image } = candidate;
  const min = Math.max(0, base.bounds.h + image.naturalHeight - maxHeight);
  const max = image.naturalHeight - 1;
  const adjusted = overlap !== suggestion.overlap || trim !== suggestion.trim;
  const duplicate = suggestion.kind === "same" || suggestion.kind === "reverse";
  const match = {
    matched: suggestion.trim ? "已匹配正文，检查固定底栏" : "已匹配重叠区域",
    same: "画面未滚动，请向下滚动后重拍",
    reverse: "似乎向上滚动了，请向下滚动后重拍",
    manual: "未找到可靠接缝，请手动对齐或重拍",
  }[suggestion.kind];
  const resize = (n: number) =>
    review({ ...candidate, overlap: n, trim: Math.min(n, trim) });
  return (
    <fieldset className="join" disabled={disabled} aria-label="检查接缝">
      <div>
        <strong>第 {base.parts.length + 1} 段</strong>
        <span
          role="status"
          data-warning={!adjusted && suggestion.kind !== "matched"}
        >
          {adjusted ? "已手动调整" : match}
        </span>
        <button onClick={inspect} title="以 100% 比例定位到接缝">
          <Icon name="lens" />
          查看接缝
        </button>
        <button
          disabled={!adjusted}
          onClick={() =>
            review({
              ...candidate,
              overlap: suggestion.overlap,
              trim: suggestion.trim,
            })
          }
        >
          恢复建议
        </button>
      </div>
      <div>
        <span>重叠</span>
        <input
          type="range"
          aria-label="重叠高度"
          min={min}
          max={max}
          value={overlap}
          onChange={(e) => resize(+e.target.value)}
        />
        <Pixels
          name="重叠像素"
          min={min}
          max={max}
          value={overlap}
          change={resize}
        />{" "}
        px
        {maxTrim(base) > 0 && (
          <>
            <span title="从上一段底部去掉这些像素，同时保留下一段等高的正文">
              去底栏
            </span>
            <Pixels
              name="裁掉上段底部"
              max={Math.min(overlap, maxTrim(base))}
              value={trim}
              change={(n) => review({ ...candidate, trim: n })}
            />{" "}
            px
          </>
        )}
      </div>
      <div>
        <button onClick={cancel}>取消拼接</button>
        <StitchDelay seconds={seconds} change={change} disabled={disabled} />
        <button onClick={retry}>
          <Icon name="retake" />
          重拍本段
        </button>
        <button
          onClick={() => confirm(true)}
          title={more ?? "确认这一段，隐藏后继续向下滚动"}
          disabled={!!more || (duplicate && !adjusted)}
        >
          确认并接拍
        </button>
        <button
          className="primary"
          disabled={duplicate && !adjusted}
          onClick={() => confirm(false)}
        >
          确认拼接
        </button>
      </div>
    </fieldset>
  );
}
