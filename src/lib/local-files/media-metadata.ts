import { formatInfoTime } from "./file-info-format";
import { readImageMetadata } from "../image-library/image-metadata";

export type MediaMetadataRows = [string, string][];
export type MediaMetadataReader = () => Promise<MediaMetadataRows>;

const MAX_VALUE = 1000;
function clean(value: unknown): string {
  if (Array.isArray(value)) return clean(value.slice(0, 50).map(clean).filter(Boolean).join("、"));
  if (value && typeof value === "object" && "name" in value) return clean((value as { name: unknown }).name);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "string" && typeof value !== "number") return "";
  // eslint-disable-next-line no-control-regex
  const text = String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return text.length > MAX_VALUE ? text.slice(0, MAX_VALUE) + "…" : text;
}

function collector() {
  const rows: MediaMetadataRows = [];
  const add = (label: string, value: unknown) => {
    const text = clean(value);
    if (text) rows.push([label, text]);
  };
  return { rows, add };
}

export async function imageMetadataRows(blob: Blob, decoded?: { width: number; height: number }): Promise<MediaMetadataRows> {
  const metadata = await readImageMetadata(blob);
  const { rows, add } = collector();
  const subtype = blob.type.split("/")[1]?.replace(/^x-/, "").replace(/\+xml$/, "").toUpperCase();
  add("格式", metadata.format || subtype);
  const width = metadata.width || metadata.extent?.width || decoded?.width || 0;
  const height = metadata.height || metadata.extent?.height || decoded?.height || 0;
  if (width && height) {
    add("像素尺寸", `${width} × ${height}`);
    add("像素数", `${((width * height) / 1_000_000).toFixed(2)} MP`);
  }
  for (const [label, value] of metadata.rows) {
    if (label === "闪光灯标记") add("闪光灯", Number(value) & 1 ? "已闪光" : "未闪光");
    else if (/时间$/.test(label) && !label.includes("曝光")) add(label, value.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3"));
    else add(label, value);
  }
  return rows;
}

/** The subset of PDFDocumentProxy needed here keeps PDF.js out of this module. */
export interface PdfMetadataSource {
  numPages: number;
  getMetadata(): Promise<{ info: object; metadata: { get(name: string): unknown } | null }>;
  getPermissions(): Promise<number[] | null>;
  getMarkInfo(): Promise<{ Marked: boolean } | null>;
  getPage(page: number): Promise<{ getViewport(options: { scale: number }): { width: number; height: number } }>;
}

export function formatPdfDate(value: unknown): string {
  const text = clean(value);
  const match = /^(?:D:)?(?!\d{4}-)(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(Z|[+-]\d{2}'?(?:\d{2})?'?)?/.exec(text);
  if (!match) {
    const parsed = /^\d{4}-/.test(text) ? new Date(text) : null;
    return parsed && Number.isFinite(parsed.getTime()) ? formatInfoTime(parsed.getTime()) : text;
  }
  const [, year, month = "01", day = "01", hour = "00", minute = "00", second = "00", zone] = match;
  const local = `${year}-${month}-${day} ${hour}:${minute}:${second}`;
  if (!zone) return local;
  const digits = zone.replace(/'/g, "");
  const offset = zone === "Z" ? "Z" : `${digits.slice(0, 3)}:${digits.slice(3, 5) || "00"}`;
  const parsed = new Date(`${local.replace(" ", "T")}${offset}`);
  return Number.isFinite(parsed.getTime()) ? formatInfoTime(parsed.getTime()) : local;
}

const PAPERS: [string, number, number][] = [["A3", 297, 420], ["A4", 210, 297], ["A5", 148, 210], ["B5", 176, 250], ["Letter", 216, 279], ["Legal", 216, 356]];
export function formatPdfPageSize(width: number, height: number): string {
  if (!(width > 0 && height > 0)) return "";
  const w = Math.round(width * 25.4 / 72), h = Math.round(height * 25.4 / 72);
  const paper = PAPERS.find(([, a, b]) => Math.abs(Math.min(w, h) - a) <= 2 && Math.abs(Math.max(w, h) - b) <= 2);
  return `${w} × ${h} mm${paper ? `（${paper[0]}）` : ""}`;
}

const PERMISSIONS: [number, string][] = [[4, "打印"], [16, "复制"], [8, "修改"], [32, "批注"], [256, "填写表单"]];

export async function pdfMetadataRows(doc: PdfMetadataSource): Promise<MediaMetadataRows> {
  const optional = <T,>(read: () => Promise<T>) => Promise.resolve().then(read).catch(() => null);
  const [{ info, metadata }, permissions, mark, page] = await Promise.all([
    doc.getMetadata(),
    optional(() => doc.getPermissions()),
    optional(() => doc.getMarkInfo()),
    optional(async () => (await doc.getPage(1)).getViewport({ scale: 1 })),
  ]);
  const data = (info ?? {}) as Record<string, unknown>;
  const field = (key: string, xmp: string) => clean(data[key]) || clean(metadata?.get(xmp));
  const { rows, add } = collector();
  add("标题", field("Title", "dc:title"));
  add("作者", field("Author", "dc:creator"));
  add("主题", field("Subject", "dc:description"));
  add("关键词", field("Keywords", "pdf:keywords"));
  add("页数", doc.numPages);
  if (page) add("首页尺寸", formatPdfPageSize(page.width, page.height));
  add("PDF 版本", data.PDFFormatVersion);
  const part = clean(metadata?.get("pdfaid:part"));
  if (part) add("PDF/A", `PDF/A-${part}${clean(metadata?.get("pdfaid:conformance")).toLowerCase()}`);
  add("语言", data.Language);
  add("创建工具", field("Creator", "xmp:creatortool"));
  add("生成程序", field("Producer", "pdf:producer"));
  add("文档创建时间", formatPdfDate(field("CreationDate", "xmp:createdate")));
  add("文档修改时间", formatPdfDate(field("ModDate", "xmp:modifydate")));
  add("加密", data.EncryptFilterName ? `是（${clean(data.EncryptFilterName)}）` : "否");
  if (permissions) add("允许的操作", PERMISSIONS.filter(([flag]) => permissions.includes(flag)).map(([, label]) => label).join("、") || "无");
  if (data.IsSignaturesPresent) add("数字签名", "包含（未验证）");
  if (data.IsAcroFormPresent || data.IsXFAPresent) add("表单", data.IsXFAPresent ? "XFA" : "AcroForm");
  if (data.IsCollectionPresent) add("PDF 包", "是");
  if (mark?.Marked) add("带标签的 PDF", "是");
  if (data.IsLinearized) add("快速 Web 查看", "是");
  if (data.Custom && typeof data.Custom === "object")
    for (const [key, value] of Object.entries(data.Custom).slice(0, 20)) add(clean(key).slice(0, 80) || "自定义属性", value);
  return rows;
}
