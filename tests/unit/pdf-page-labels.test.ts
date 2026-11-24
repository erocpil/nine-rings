import { expect, it } from "vitest";
import { resolvePdfPage } from "../../src/lib/local-files/pdf-page-labels";

it("resolves printed labels before page positions with explicit numeric fallback", () => {
  const labels = ["i", "i", "12", "A-3"];
  expect(resolvePdfPage("I", labels, 4)).toBe("ambiguous");
  expect(resolvePdfPage("12", labels, 4)).toBe(3);
  expect(resolvePdfPage("a-3", labels, 4)).toBe(4);
  expect(resolvePdfPage("#2", labels, 4)).toBe(2);
  expect(resolvePdfPage("4", labels, 4)).toBe(4);
  expect(resolvePdfPage("1", [], 4)).toBe(1);
  expect(resolvePdfPage("#5", labels, 4)).toBeNull();
  expect(resolvePdfPage("missing", labels, 4)).toBeNull();
});
