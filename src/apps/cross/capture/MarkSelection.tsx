import {
  dimensions,
  markBox,
  toView,
  viewBox,
  type Mark,
  type Scene,
} from "./scene";
import { edges, handles, isArea, isSegment, type Handle } from "./handles";
import type { Point } from "./geometry";

export function MarkSelection({
  scene,
  mark,
  scale,
}: {
  scene: Scene;
  mark: Mark;
  scale: number;
}) {
  const { w, h } = dimensions(scene);
  const control = (name: Handle, p: Point) => {
    if (p.x < 0 || p.y < 0 || p.x > w || p.y > h) return null;
    const label = "调整" + handles[name];
    return (
      <button
        key={name}
        type="button"
        data-mark-handle={name}
        aria-label={label}
        title={label + " · 拖动或用方向键微调"}
        style={{
          left: (p.x / w) * 100 + "%",
          top: (p.y / h) * 100 + "%",
          cursor: isSegment(mark) ? "crosshair" : name + "-resize",
        }}
      />
    );
  };
  if (isSegment(mark))
    return (
      <div className="mark-selection">
        {control("start", toView(scene, mark.points[0]))}
        {control("end", toView(scene, mark.points[1]))}
      </div>
    );
  const box = viewBox(scene, markBox(mark));
  return (
    <div className="mark-selection">
      <div
        className="mark-outline"
        style={{
          left: (box.x / w) * 100 + "%",
          top: (box.y / h) * 100 + "%",
          width: (box.w / w) * 100 + "%",
          height: (box.h / h) * 100 + "%",
        }}
      />
      {isArea(mark) &&
        edges.map((edge) => {
          // Leave room for moving small shapes by dragging their center.
          if ((edge === "n" || edge === "s") && box.w * scale < 46) return null;
          if ((edge === "e" || edge === "w") && box.h * scale < 46) return null;
          return control(edge, {
            x:
              box.x +
              box.w * (edge.includes("w") ? 0 : edge.includes("e") ? 1 : 0.5),
            y:
              box.y +
              box.h * (edge.includes("n") ? 0 : edge.includes("s") ? 1 : 0.5),
          });
        })}
    </div>
  );
}
