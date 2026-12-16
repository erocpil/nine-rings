import { expect, it } from "vitest";
import {
  pdfSpread,
  pdfSpreadRange,
  pdfSpreadSize,
} from "../../src/lib/local-files/pdf-spread";

it("tracks paired and unpaired pages with a dedicated cover", () => {
  expect(pdfSpreadRange(1, 6, "cover")).toEqual({
    first: 1,
    last: 1,
    previous: 0,
    next: 2,
  });
  expect(pdfSpreadRange(2, 6, "cover")).toEqual({
    first: 2,
    last: 3,
    previous: 1,
    next: 4,
  });
  expect(pdfSpreadRange(3, 6, "cover")).toEqual(pdfSpreadRange(2, 6, "cover"));
  expect(pdfSpreadRange(6, 6, "cover")).toEqual({
    first: 6,
    last: 6,
    previous: 4,
    next: 7,
  });
  expect(pdfSpreadRange(4, 5, "facing")).toEqual({
    first: 3,
    last: 4,
    previous: 1,
    next: 5,
  });
  expect(pdfSpreadRange(5, 5, "facing")).toEqual({
    first: 5,
    last: 5,
    previous: 3,
    next: 6,
  });
  expect(pdfSpreadRange(1, 1, "facing")).toEqual({
    first: 1,
    last: 1,
    previous: 0,
    next: 2,
  });
  expect(pdfSpreadRange(3, 5, "none")).toEqual({
    first: 3,
    last: 3,
    previous: 2,
    next: 4,
  });
});
it("paginates each paper size exactly once forward and back", () => {
  for (const spread of ["none", "cover", "facing"] as const)
    for (let count = 1; count <= 12; count++) {
      const visited: number[] = [];
      let page = 1,
        previous = 0;
      while (page <= count) {
        const row = pdfSpreadRange(page, count, spread);
        expect(row.previous).toBe(previous);
        expect(row.next).toBeGreaterThan(page);
        visited.push(row.first);
        if (row.last !== row.first) visited.push(row.last);
        previous = page;
        page = row.next;
      }
      expect(visited).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    }
});
it("combines actual viewports and defaults invalid layouts to one column", () => {
  expect(pdfSpread("cover")).toBe("cover");
  expect(pdfSpread("facing")).toBe("facing");
  expect(pdfSpread("broken")).toBe("none");
  expect(pdfSpread(undefined)).toBe("none");
  const first = { width: 200, height: 310 };
  expect(pdfSpreadSize(first)).toEqual({ width: 400, height: 310 });
  expect(pdfSpreadSize(first, { width: 300, height: 470 })).toEqual({
    width: 500,
    height: 470,
  });
});
