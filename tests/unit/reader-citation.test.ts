import { expect, it } from "vitest";
import { readerCitation } from "../../src/lib/local-files/reader-citation";

it("copies the physical PDF page with a non-redundant page label", () => {
  expect(
    readerCitation("/private/a.pdf", { format: "PDF", page: 3, label: "A-1" }),
  ).toBe("a.pdf · 第 3 页（A-1）");
  expect(
    readerCitation("C:\\work\\b.pdf", { format: "PDF", page: 3, label: "3" }),
  ).toBe("b.pdf · 第 3 页");
  expect(readerCitation(undefined, { format: "PDF", page: 1 })).toBe(
    "PDF · 第 1 页",
  );
});
it("retains chapter numbers in scroll mode and keeps untrusted titles on one line", () => {
  expect(
    readerCitation("a.epub", {
      format: "EPUB",
      chapter: 5,
      title: " 前\n后\u202e",
      page: 2,
    }),
  ).toBe("a.epub · 第 5 章 · 前 后 · 本章第 2 页");
  expect(readerCitation("b.epub", { format: "EPUB", chapter: 1 })).toBe(
    "b.epub · 第 1 章",
  );
  expect(
    readerCitation("c.epub", {
      format: "EPUB",
      chapter: 1,
      title: "长".repeat(1000),
    }).length,
  ).toBeLessThan(210);
});
