import { fontUnit, mosaicUnit, type Mark, type Tool } from "./scene";

export type MarkStyle = Pick<Mark, "color" | "width">;

export const toolKeys: Record<Tool, string> = {
  select: "V",
  arrow: "A",
  line: "L",
  rect: "R",
  ellipse: "E",
  text: "T",
  pen: "P",
  highlight: "H",
  step: "N",
  mask: "B",
  mosaic: "M",
  lens: "Z",
  crop: "C",
};

const byKey = new Map(
  Object.entries(toolKeys).map(([tool, key]) => [key, tool as Tool]),
);
export function toolFromKey(key: string) {
  return key.length === 1 ? byKey.get(key.toUpperCase()) : undefined;
}

export const swatches = {
  红色: "#ed4141",
  橙色: "#fa822b",
  黄色: "#ffcc26",
  绿色: "#18af69",
  蓝色: "#2377ed",
  紫色: "#9655db",
  白色: "#ffffff",
  黑色: "#15171a",
};

export const defaultStyle = (tool: Tool): MarkStyle => ({
  color: tool === "highlight" ? swatches.黄色 : swatches.红色,
  width: 5,
});

// Store the same units as the painter. Users pick the resulting font or
// mosaic cell size, not the stroke width used internally to derive it.
export function toolSize(kind: Tool) {
  if (kind === "text" || kind === "step")
    return {
      label: "字号",
      unit: fontUnit,
      values: [14, 16, 18, 20, 24, 25, 28, 32, 36, 40, 48, 60, 72, 80],
    };
  if (kind === "mosaic")
    return { label: "方格", unit: mosaicUnit, values: [8, 12, 20, 32, 48, 64] };
  if (
    kind === "select" ||
    kind === "crop" ||
    kind === "mask" ||
    kind === "highlight"
  )
    return undefined;
  return { label: "粗细", unit: 1, values: [1, 2, 3, 5, 8, 12, 16] };
}
