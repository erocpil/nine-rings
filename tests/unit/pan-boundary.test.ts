import { expect, it } from "vitest";
import {
  constrainPanAxis,
  constrainPanRange,
  contentPanRange,
  visiblePanLimit,
} from "../../src/lib/pan-boundary";
it("stops at either edge and allows returning from old out-of-range positions", () => {
  expect(constrainPanAxis(0, 999, 100)).toBe(100);
  expect(constrainPanAxis(100, 120, 100)).toBe(100);
  expect(constrainPanAxis(0, -999, 100)).toBe(-100);
  expect(constrainPanAxis(-100, -120, 100)).toBe(-100);
  expect(constrainPanAxis(200, 300, 100)).toBe(200);
  expect(constrainPanAxis(200, 180, 100)).toBe(180);
  expect(constrainPanAxis(-200, -300, 100)).toBe(-200);
  expect(constrainPanAxis(-200, -180, 100)).toBe(-180);
  expect(visiblePanLimit(32, 800)).toBe(392);
});
it("lets a top-aligned tall diagram pan until the lower edge meets the viewport", () => {
  expect(contentPanRange(0, 2498, 643, 1)).toEqual({ min: -1855, max: 0 });
  expect(constrainPanRange(0, -4000, -1855, 0)).toBe(-1855);
  expect(constrainPanRange(-1855, -2000, -1855, 0)).toBe(-1855);
  expect(constrainPanRange(-1855, -1800, -1855, 0)).toBe(-1800);
});
it("keeps a centered overflow symmetric and a fitting diagram locked", () => {
  expect(contentPanRange(-927.5, 2498, 643, 1)).toEqual({
    min: -927.5,
    max: 927.5,
  });
  expect(contentPanRange(221.5, 200, 643, 1)).toEqual({ min: 0, max: 0 });
  expect(contentPanRange(221.5, 200, 643, 8)).toEqual({
    min: -478.5,
    max: 478.5,
  });
});
