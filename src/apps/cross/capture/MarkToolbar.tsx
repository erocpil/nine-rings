import { useContext, type CSSProperties, type ReactNode } from "react";
import { CaptureIcon as Icon, IndependentCapture } from "./CaptureIcon";
import { tools, type Tool } from "./scene";
import { toolKeys, toolSize, swatches, type MarkStyle } from "./tool-settings";

const tips: Partial<Record<Tool, string>> = {
  select: "拖动控制点调整范围，方向键微调",
  arrow: "按住 Shift 以 15° 为间隔对齐",
  line: "按住 Shift 以 15° 为间隔对齐",
  rect: "按住 Shift 绘制正方形",
  ellipse: "按住 Shift 绘制正圆",
  step: "每次单击自动递增编号",
  mask: "使用不透明色块遮盖",
  mosaic: "像素化选定区域",
  lens: "按住 Shift 绘制正圆",
  crop: "按住 Shift 裁成正方形",
};

export function MarkTools({
  tool,
  disabled,
  onSelect,
  onRotate,
}: {
  tool: Tool;
  disabled: boolean;
  onSelect: (tool: Tool) => void;
  onRotate: () => void;
}) {
  const independent = useContext(IndependentCapture);
  return (
    <fieldset className="mark-tools" aria-label="标注工具" disabled={disabled}>
      {(Object.keys(tools) as Tool[]).map((kind) => (
        <button
          key={kind}
          aria-pressed={tool === kind}
          aria-keyshortcuts={toolKeys[kind]}
          data-tool={kind}
          title={[`${tools[kind]} (${toolKeys[kind]})`, tips[kind]]
            .filter(Boolean)
            .join(" · ")}
          onClick={() => onSelect(kind)}
        >
          <Icon name={kind} />
          <span className="mark-tool-label">{tools[kind]}</span>
        </button>
      ))}
      <button title="顺时针旋转 90°" onClick={onRotate}>
        <Icon name="rotate" />
        <span className="mark-tool-label">
          {independent ? "旋转" : "旋转 ↻"}
        </span>
      </button>
    </fieldset>
  );
}

const instructions: Partial<Record<Tool, string>> = {
  select: "单击标注后拖动，或用方向键微调",
  mask: "拖动绘制不透明遮盖",
  crop: "拖动保留区域，松开完成裁剪",
};

export function MarkProperties({
  kind,
  color,
  width,
  onStyle,
  disabled,
  children,
}: MarkStyle & {
  kind: Tool;
  disabled: boolean;
  onStyle: (style: MarkStyle) => void;
  children: ReactNode;
}) {
  const size = toolSize(kind);
  const hint = instructions[kind];
  return (
    <fieldset className="mark-style" aria-label="标注样式" disabled={disabled}>
      {hint ? (
        <span className="mark-hint">{hint}</span>
      ) : (
        <div className="mark-properties">
          {kind !== "mosaic" && (
            <div className="mark-colors" role="group" aria-label="常用颜色">
              {Object.entries(swatches).map(([title, value]) => (
                <button
                  key={value}
                  aria-label={title}
                  title={title}
                  aria-pressed={value === color}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onStyle({ width, color: value })}
                >
                  <span style={{ backgroundColor: value }} />
                </button>
              ))}
              <label
                title="自定义颜色"
                className="mark-custom-color"
                style={{ "--mark-color": color } as CSSProperties}
              >
                <input
                  aria-label="标注颜色"
                  type="color"
                  value={color}
                  onChange={(event) =>
                    onStyle({ width, color: event.target.value })
                  }
                />
              </label>
            </div>
          )}
          {size && (
            <label>
              {size.label}
              <select
                aria-label={"标注" + size.label}
                value={Math.round(width * size.unit)}
                onChange={(event) =>
                  onStyle({ color, width: +event.target.value / size.unit })
                }
              >
                {size.values.map((value) => (
                  <option key={value} value={value}>
                    {value} px
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {children}
    </fieldset>
  );
}
