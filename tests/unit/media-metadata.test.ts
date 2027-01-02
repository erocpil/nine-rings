import { formatInfoTime } from "../../src/lib/local-files/file-info-format";
import { describe, expect, it } from "vitest";
import {
  createImageObjectUrl,
  localImageBlob,
  revokeImageObjectUrl,
} from "../../src/lib/local-files/image-object-url";
import {
  IMAGE_METADATA_BYTES,
  parseImageMetadata,
  readImageMetadata,
} from "../../src/lib/image-library/image-metadata";
import { releaseBrowserPreview } from "../../src/lib/local-files/browser-preview";
import {
  formatPdfDate,
  formatPdfPageSize,
  imageMetadataRows,
  pdfMetadataRows,
  type PdfMetadataSource,
} from "../../src/lib/local-files/media-metadata";
import {
  concatBytes,
  exifTiff,
  sampleExif,
  withJpegExif,
} from "../helpers/exif-fixture";

const u32 = (value: number, little = false) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, little);
  return bytes;
};
const parse = (bytes: Uint8Array) =>
  parseImageMetadata(bytes.slice().buffer as ArrayBuffer);
const blobOf = (bytes: Uint8Array, type = "") =>
  new Blob([bytes.slice().buffer as ArrayBuffer], { type });
const riff = (kind: string, body: Uint8Array) =>
  concatBytes(kind, u32(body.length, true), body, body.length % 2 ? [0] : []);
const webp = (...chunks: Uint8Array[]) =>
  concatBytes("RIFF", u32(0, true), "WEBP", ...chunks);
const png = (kind: string, body: Uint8Array) =>
  concatBytes(
    [137],
    "PNG\r\n\x1a\n",
    u32(13),
    "IHDR",
    u32(640),
    u32(480),
    [8, 2, 0, 0, 0],
    u32(0),
    u32(body.length),
    kind,
    body,
    u32(0),
  );
const jpeg = withJpegExif(new Uint8Array([255, 216, 255, 217]));

describe("owned image bytes", () => {
  it("exposes bytes only while the object URL is alive", async () => {
    const blob = blobOf(jpeg, "image/jpeg");
    const url = createImageObjectUrl(blob);
    expect(localImageBlob(url)).toBe(blob);
    releaseBrowserPreview({ kind: "image", value: url });
    expect(localImageBlob(url)).toBeUndefined();
    const other = createImageObjectUrl(blob);
    revokeImageObjectUrl(other);
    expect(localImageBlob(other)).toBeUndefined();
  });
  it("decodes base64 data URLs and ignores everything else", async () => {
    const blob = localImageBlob("data:image/png;base64,AQID")!;
    expect(blob.type).toBe("image/png");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(localImageBlob("data:image/png;base64,%%%")).toBeUndefined();
    expect(localImageBlob("https://example.com/a.png")).toBeUndefined();
  });
});

describe("image metadata", () => {
  it("formats camera EXIF for display", async () => {
    const rows = Object.fromEntries(
      await imageMetadataRows(blobOf(jpeg), { width: 2000, height: 1000 }),
    );
    expect(rows).toMatchObject({
      格式: "JPEG",
      像素尺寸: "2000 × 1000",
      像素数: "2.00 MP",
      相机品牌: "Acme",
      "曝光时间（秒）": "1/250",
      "光圈 F": "2.8",
      曝光程序: "光圈优先",
      ISO: "400",
      拍摄时间: "2026-12-31 08:09:10",
      闪光灯: "未闪光",
      镜头型号: "50mm Prime",
    });
  });
  it("falls back to the MIME type and omits unknown values", async () => {
    expect(
      await imageMetadataRows(blobOf(concatBytes("<svg/>"), "image/svg+xml")),
    ).toEqual([["格式", "SVG"]]);
    expect(await imageMetadataRows(blobOf(new Uint8Array()))).toEqual([]);
    const rows = await imageMetadataRows(
      blobOf(
        exifTiff(
          [],
          [
            [0x9209, 1],
            [0x8822, 0],
            [0x13b, "x".repeat(1500)],
          ],
        ),
      ),
    );
    expect(rows).toContainEqual(["闪光灯", "已闪光"]);
    expect(rows.some(([label]) => label === "曝光程序")).toBe(false);
    expect(rows.find(([label]) => label === "作者")![1]).toHaveLength(1001);
  });
  it("reads TIFF layout and WebP metadata", async () => {
    expect(
      parse(
        exifTiff([
          [0x100, 800],
          [0x101, 600],
          [0x102, 8],
          [0x103, 5],
        ]),
      ),
    ).toEqual({
      format: "TIFF",
      width: 800,
      height: 600,
      rows: [
        ["每通道位深", "8"],
        ["压缩", "LZW"],
      ],
    });
    expect(parse(exifTiff([[0x103, 99]])).rows).toEqual([["压缩", "99"]]);
    const lossy = concatBytes([0, 0, 0, 0x9d, 1, 0x2a, 100, 0, 50, 0]);
    expect(parse(webp(riff("VP8 ", lossy)))).toMatchObject({
      width: 100,
      height: 50,
    });
    const lossless = concatBytes([0x2f], u32(99 | (49 << 14), true));
    expect(parse(webp(riff("VP8L", lossless)))).toMatchObject({
      width: 100,
      height: 50,
    });
    const extended = riff("VP8X", new Uint8Array(10));
    for (const body of [sampleExif(), concatBytes("Exif\0\0", sampleExif())])
      expect(parse(webp(extended, riff("EXIF", body))).rows).toContainEqual([
        "ISO",
        "400",
      ]);
    const large = riff("VP8 ", new Uint8Array(IMAGE_METADATA_BYTES));
    const tail = await readImageMetadata(
      blobOf(webp(extended, large, riff("EXIF", sampleExif()))),
    );
    expect(tail.rows).toContainEqual(["ISO", "400"]);
    expect(tail.rows[0]).toEqual(["透明通道", "无"]);
    expect(
      (await readImageMetadata(blobOf(webp(extended, large)))).rows,
    ).toHaveLength(2);
  });
  it("reads uncompressed PNG text", () => {
    const rows = (kind: string, body: string) =>
      parse(png(kind, concatBytes(body))).rows.slice(2);
    expect(rows("tEXt", "Author\0Ann")).toEqual([["作者", "Ann"]]);
    expect(rows("iTXt", "Title\0\0\0en\0T\0Hello")).toEqual([
      ["标题", "Hello"],
    ]);
    expect(rows("iTXt", "Title\0\x01\0\0\0zip")).toEqual([]);
    expect(rows("tEXt", "constructor\0x")).toEqual([]);
  });
  it("reads HEIF and AVIF containers", async () => {
    const box = (kind: string, body: Uint8Array) =>
      concatBytes(u32(body.length + 8), kind, body);
    const ispe = (w: number, h: number) =>
      box("ispe", concatBytes(u32(0), u32(w), u32(h)));
    const heic = concatBytes(
      box("ftyp", concatBytes("heic", u32(0), "mif1")),
      "Exif\0\0",
      ispe(512, 512),
      ispe(4000, 3000),
      ispe(320, 240),
      u32(6),
      "Exif\0\0",
      sampleExif(),
    );
    const rows = await imageMetadataRows(blobOf(heic));
    expect(rows).toContainEqual(["格式", "HEIF"]);
    expect(rows).toContainEqual(["像素尺寸", "4000 × 3000"]);
    expect(rows).toContainEqual(["相机型号", "Acme One"]);
    expect(parse(box("ftyp", concatBytes("avif", u32(0)))).format).toBe("AVIF");
    expect(
      parse(box("ftyp", concatBytes("isom", u32(0)))).format,
    ).toBeUndefined();
  });
});

describe("PDF metadata", () => {
  const source = (
    info: object,
    xmp?: Record<string, unknown>,
    extra: Partial<PdfMetadataSource> = {},
  ): PdfMetadataSource => ({
    numPages: 12,
    getMetadata: async () => ({
      info,
      metadata: xmp ? { get: (name) => xmp[name] } : null,
    }),
    getPermissions: async () => null,
    getMarkInfo: async () => null,
    getPage: async () => ({ getViewport: () => ({ width: 595, height: 842 }) }),
    ...extra,
  });
  it("shows document information and structure", async () => {
    const rows = Object.fromEntries(
      await pdfMetadataRows(
        source(
          {
            Title: "报告",
            Author: "Ann",
            Subject: "S",
            Keywords: "k",
            PDFFormatVersion: "1.7",
            Language: "zh-CN",
            Creator: "Writer",
            Producer: "Maker",
            CreationDate: "D:20260102030405",
            EncryptFilterName: "Standard",
            IsSignaturesPresent: true,
            IsAcroFormPresent: true,
            IsCollectionPresent: true,
            IsLinearized: true,
            Custom: { Company: "Acme", "": 3, Skip: {} },
          },
          { "pdfaid:part": "2", "pdfaid:conformance": "B" },
          {
            getPermissions: async () => [4, 16],
            getMarkInfo: async () => ({ Marked: true }),
          },
        ),
      ),
    );
    expect(rows).toMatchObject({
      标题: "报告",
      作者: "Ann",
      主题: "S",
      关键词: "k",
      页数: "12",
      首页尺寸: "210 × 297 mm（A4）",
      "PDF 版本": "1.7",
      "PDF/A": "PDF/A-2b",
      语言: "zh-CN",
      创建工具: "Writer",
      生成程序: "Maker",
      文档创建时间: "2026-01-02 03:04:05",
      加密: "是（Standard）",
      允许的操作: "打印、复制",
      数字签名: "包含（未验证）",
      表单: "AcroForm",
      "PDF 包": "是",
      "带标签的 PDF": "是",
      "快速 Web 查看": "是",
      Company: "Acme",
      自定义属性: "3",
    });
    expect(rows.Skip).toBeUndefined();
  });
  it("falls back to XMP and tolerates missing optional data", async () => {
    const fail = async () => {
      throw new Error("broken");
    };
    const rows = Object.fromEntries(
      await pdfMetadataRows(
        source(
          { IsXFAPresent: true },
          {
            "dc:creator": ["A", "B"],
            "dc:title": "X",
            "pdf:producer": { name: "P" },
          },
          { getPermissions: fail, getMarkInfo: fail, getPage: fail },
        ),
      ),
    );
    expect(rows).toEqual({
      标题: "X",
      作者: "A、B",
      页数: "12",
      生成程序: "P",
      加密: "否",
      表单: "XFA",
    });
    expect(
      await pdfMetadataRows(
        source({ C: 1, Custom: { Flag: true } }, undefined, {
          getPermissions: async () => [],
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        ["允许的操作", "无"],
        ["Flag", "是"],
      ]),
    );
    expect(
      await pdfMetadataRows(
        source(null as unknown as object, undefined, {
          getMetadata: async () => ({
            info: null as unknown as object,
            metadata: null,
          }),
        }),
      ),
    ).toContainEqual(["加密", "否"]);
    await expect(
      pdfMetadataRows(source({}, undefined, { getMetadata: fail })),
    ).rejects.toThrow("broken");
  });
  it("formats dates and page sizes", () => {
    const expected = formatInfoTime(Date.parse("2026-01-02T03:04:05+08:00"));
    expect(formatPdfDate("D:20260102030405+08'00'")).toBe(expected);
    expect(formatPdfDate("D:20260102030405+08")).toBe(expected);
    expect(formatPdfDate("2026-01-02T03:04:05+08:00")).toBe(expected);
    expect(formatPdfDate("D:20260101190405Z")).toBe(expected);
    expect(formatPdfDate("D:2026")).toBe("2026-01-01 00:00:00");
    expect(formatPdfDate("D:20269999Z")).toBe("2026-99-99 00:00:00");
    expect(formatPdfDate("unknown")).toBe("unknown");
    expect(formatPdfDate(undefined)).toBe("");
    expect(formatPdfPageSize(792, 612)).toBe("279 × 216 mm（Letter）");
    expect(formatPdfPageSize(72, 72)).toBe("25 × 25 mm");
    expect(formatPdfPageSize(0, 72)).toBe("");
  });
});
