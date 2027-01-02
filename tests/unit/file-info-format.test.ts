import { expect, it } from "vitest";
import {
  describeFileKind,
  describePermissions,
  formatExactSize,
  formatInfoAge,
  formatInfoSize,
  formatInfoTime,
  textInfoRows,
} from "../../src/lib/local-files/file-info-format";

it("formats sizes and times", () => {
  expect(formatInfoSize(1023)).toBe("1023 B");
  expect(formatExactSize(12)).toBe("12 B");
  expect(formatExactSize(16399)).toBe("16.0 KB（16,399 字节）");
  expect(formatInfoSize(3 * 1024 ** 3)).toBe("3.0 GB");
  expect(formatInfoTime(new Date(2027, 0, 2, 3, 4, 5).getTime())).toBe(
    "2027-01-02 03:04:05",
  );
  expect([null, undefined, NaN].map(formatInfoTime)).toEqual(["", "", ""]);
  const age = (seconds: number) => formatInfoAge(0, seconds * 1000);
  expect(
    [-1, 5, 120, 7200, 86400 * 3, 86400 * 65, 86400 * 800].map(age),
  ).toEqual([
    "",
    "刚刚",
    "2 分钟前",
    "2 小时前",
    "3 天前",
    "2 个月前",
    "2 年前",
  ]);
});

it("describes permissions", () => {
  expect(describePermissions("755")).toEqual({
    symbolic: "rwxr-xr-x（755）",
    access: "可读写",
  });
  expect(describePermissions("4755").symbolic).toBe("rwsr-xr-x（4755）");
  expect(describePermissions("1644")).toEqual({
    symbolic: "rw-r--r-T（1644）",
    access: "可读写",
  });
  expect(describePermissions("444").access).toBe("只读");
  expect(describePermissions("200").access).toBe("只写");
  expect(describePermissions("0").access).toBe("无读写权限");
  expect(describePermissions("只读", true).access).toBe("只读");
  expect(describePermissions("可写").access).toBe("可写");
  expect(describePermissions(undefined, true).access).toBe("只读");
  expect(describePermissions(undefined).access).toBe("");
});

it("names file kinds", () => {
  expect(
    ["a", "a.pdf", "a.epub", "a.png", "a.webp", "a.md", "a.txt", ".env"].map(
      (name) => describeFileKind(name, name === "a").label,
    ),
  ).toEqual([
    "文件夹",
    "PDF 文档",
    "EPUB 电子书",
    "PNG 图像",
    "WEBP 图像",
    "Markdown 文档",
    "纯文本",
    "文件",
  ]);
});

it("counts text and reports the original format", () => {
  expect(textInfoRows("")).toEqual([
    ["行数", "0"],
    ["字符数", "0"],
  ]);
  expect(
    textInfoRows("😀", { bom: true, lineEnding: "lf", encoding: "utf-16le" }),
  ).toEqual([
    ["行数", "1"],
    ["字符数", "1"],
    ["编码", "UTF-16LE（含 BOM）"],
  ]);
  expect(textInfoRows("a\nb\n", { bom: false, lineEnding: "crlf" })).toEqual([
    ["行数", "2"],
    ["字符数", "4"],
    ["编码", "UTF-8"],
    ["换行符", "CRLF"],
  ]);
  expect(textInfoRows("a\nb", { bom: false, lineEnding: "mixed" })[3]).toEqual([
    "换行符",
    "混合",
  ]);
});
