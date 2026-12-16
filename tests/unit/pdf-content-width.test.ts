import { expect, it, vi } from "vitest";
import {
  measurePdfInk,
  spreadInk,
  samplePdfInk,
} from "../../src/lib/local-files/pdf-content-width";

function pixels(from: number, to: number, tone = 0, rows = 100) {
  const data = new Uint8ClampedArray(100 * 100 * 4).fill(255);
  for (let y = 0; y < rows; y++)
    for (let x = from; x < to; x++) data[(100 * y + x) * 4] = tone;
  return { width: 100, height: 100, data };
}
it("allows room around off-centre, lightly coloured content", () => {
  const coloured = measurePdfInk(pixels(26, 78, 230));
  expect(coloured?.left).toBeCloseTo(0.22);
  expect(coloured?.right).toBeCloseTo(0.82);
  const narrow = measurePdfInk(pixels(40, 58));
  expect(narrow!.right - narrow!.left).toBeCloseTo(0.36);
});
it("keeps ordinary page width for unreliable, blank, transparent and full pages", () => {
  for (const sample of [
    pixels(0, 100),
    pixels(0, 100, 255),
    pixels(50, 58),
    pixels(30, 90, 0, 1),
    pixels(50, 80, 246),
    { ...pixels(50, 70), width: 0 },
    { ...pixels(30, 80), data: new Uint8ClampedArray(100 * 100 * 4) },
  ])
    expect(measurePdfInk(sample)).toBeNull();
});
it("only removes the two outer margins of a mixed-size spread and requires both samples", () => {
  const left = { left: 0.2, right: 0.8 },
    right = { left: 0.15, right: 0.9 };
  const result = spreadInk(left, right, 100, 300);
  expect(result?.left).toBeCloseTo(0.05);
  expect(result?.right).toBeCloseTo(0.925);
  expect(spreadInk(left, null, 100, 300)).toBeNull();
  expect(spreadInk(null, right, 100, 300)).toBeNull();
  expect(spreadInk(left, right, 0, 300)).toBeNull();
});
it("bounds canvas dimensions and cancels abandoned samples", async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ getImageData: () => pixels(20, 60) }),
  };
  vi.stubGlobal("document", { createElement: () => canvas });
  try {
    const getViewport = ({
      scale,
      rotation,
    }: {
      scale: number;
      rotation: number;
    }) => ({ width: 2000 * scale, height: 3000 * scale, rotation });
    const render = vi.fn(() => ({ promise: Promise.resolve(), cancel }));
    const sample = samplePdfInk(
      { getViewport, render, rotate: 90 } as never,
      270,
      controller.signal,
    );
    expect(canvas.height).toBe(480);
    controller.abort();
    await expect(sample).rejects.toThrow();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    const ok = await samplePdfInk(
      { getViewport, render, rotate: 0 } as never,
      0,
      new AbortController().signal,
    );
    expect(ok?.width).toBe(2000);
    expect(ok?.ink).not.toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
