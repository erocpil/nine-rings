import {
  dimensions,
  fontSize,
  markBox,
  mosaicUnit,
  viewBox,
  type Mark,
  type Scene,
} from "./scene";
import type { Box } from "./geometry";

type Context = CanvasRenderingContext2D;
function imageEffect(ctx: Context, s: Scene, m: Mark, scale: number) {
  const b = viewBox(s, markBox(m));
  const x = b.x * scale,
    y = b.y * scale,
    w = b.w * scale,
    h = b.h * scale;
  if (
    w < 1 ||
    h < 1 ||
    x >= ctx.canvas.width ||
    x + w <= 0 ||
    y >= ctx.canvas.height ||
    y + h <= 0
  )
    return;
  ctx.save();
  ctx.resetTransform();
  if (m.kind === "lens") {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(ctx.canvas, x + w / 4, y + h / 4, w / 2, h / 2, x, y, w, h);
    ctx.lineWidth = m.width * scale * 2;
    ctx.stroke();
  } else {
    const temp = document.createElement("canvas");
    const cell = m.width * mosaicUnit;
    temp.width = Math.max(1, Math.floor(b.w / cell));
    temp.height = Math.max(1, Math.floor(b.h / cell));
    temp
      .getContext("2d")!
      .drawImage(ctx.canvas, x, y, w, h, 0, 0, temp.width, temp.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(temp, x, y, w, h);
    temp.width = 0;
  }
  ctx.restore();
}
function mark(ctx: Context, s: Scene, m: Mark, scale: number) {
  const a = m.points[0],
    last = m.points[m.points.length - 1];
  const { x, y, w, h } = markBox(m);
  ctx.save();
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.lineWidth = m.width;
  ctx.fillStyle = ctx.strokeStyle = m.color;
  ctx.beginPath();
  switch (m.kind) {
    case "arrow":
    case "line":
    case "pen":
      ctx.moveTo(a.x, a.y);
      for (const p of m.points) ctx.lineTo(p.x, p.y);
      ctx.stroke();
      if (m.kind === "arrow") {
        const angle = Math.atan2(last.y - a.y, last.x - a.x);
        const len = Math.min(m.width * 5, Math.hypot(w, h) * 0.6);
        ctx.translate(last.x, last.y);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-len, -len * 0.48);
        ctx.lineTo(-len, len * 0.48);
        ctx.closePath();
        ctx.fill();
      }
      break;
    case "rect":
      ctx.strokeRect(x, y, w, h);
      break;
    case "ellipse":
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "highlight":
      ctx.globalAlpha = 0.35;
      ctx.fillRect(x, y, w, h);
      break;
    case "mask":
      ctx.fillStyle = "#15171a";
      ctx.fillRect(x, y, w, h);
      break;
    case "text":
      ctx.translate(a.x, a.y);
      ctx.rotate((-(m.createdTurn ?? 0) * Math.PI) / 2);
      ctx.font = "600 " + fontSize(m) + "px system-ui, sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(m.text ?? "", 0, 0);
      break;
    case "step":
      ctx.translate(a.x, a.y);
      ctx.rotate((-(m.createdTurn ?? 0) * Math.PI) / 2);
      ctx.arc(0, 0, fontSize(m), 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "bold " + fontSize(m) + "px system-ui";
      ctx.lineWidth = Math.max(2, m.width / 2);
      ctx.strokeStyle = "#0006";
      ctx.strokeText(m.text ?? "", 0, 0);
      ctx.fillStyle = "white";
      ctx.fillText(m.text ?? "", 0, 0);
      break;
    case "mosaic":
    case "lens":
      imageEffect(ctx, s, m, scale);
      break;
  }
  ctx.restore();
}

// Preview resolution is capped. Only the final export renders at full size.
export function paint(
  canvas: HTMLCanvasElement,
  s: Scene,
  preview?: { scale: number; seam?: number; crop?: Box },
) {
  const { w, h } = dimensions(s);
  const scale = preview?.scale ?? 1;
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("此设备无法创建画布，请缩小截图范围。");
  ctx.resetTransform();
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate([0, w, w, 0][s.turn], [0, 0, h, h][s.turn]);
  ctx.rotate((s.turn * Math.PI) / 2);
  ctx.translate(-s.bounds.x, -s.bounds.y);
  let top = 0;
  for (const [index, { image, skip }] of s.parts.entries()) {
    const partHeight =
      image.naturalHeight - skip - (s.parts[index + 1]?.trimPrevious ?? 0);
    ctx.drawImage(
      image,
      0,
      skip,
      image.naturalWidth,
      partHeight,
      0,
      top,
      image.naturalWidth,
      partHeight,
    );
    top += partHeight;
  }
  for (const m of s.marks) mark(ctx, s, m, scale);
  if (preview?.seam) {
    const y = preview.seam;
    // Keep the actual join visible between the dashes, including at 100%.
    ctx.save();
    ctx.strokeStyle = "#00b58dcc";
    ctx.lineWidth = 1 / scale;
    ctx.setLineDash([6 / scale, 6 / scale]);
    ctx.beginPath();
    ctx.moveTo(s.bounds.x, y);
    ctx.lineTo(s.bounds.x + s.bounds.w, y);
    ctx.stroke();
    ctx.restore();
  }
  const box = preview?.crop;
  if (box) {
    const { x, y, w: bw, h: bh } = box;
    const b = s.bounds;
    ctx.fillStyle = "#0007";
    ctx.beginPath();
    ctx.rect(b.x, b.y, b.w, b.h);
    ctx.rect(x, y, bw, bh);
    ctx.fill("evenodd");
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2 / scale;
    ctx.strokeRect(x, y, bw, bh);
    ctx.strokeStyle = "#2162ce";
    ctx.setLineDash([5 / scale, 4 / scale]);
    ctx.strokeRect(x, y, bw, bh);
  }
  ctx.restore();
}
