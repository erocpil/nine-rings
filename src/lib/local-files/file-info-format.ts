import type { LocalFileFormat } from "./file-model";
import { browserPreviewKind } from "./browser-preview";
import { localFileExtension, localFileTypeLabel } from "./tree";

export function formatInfoSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export function formatExactSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${formatInfoSize(bytes)}（${bytes.toLocaleString("en-US")} 字节）`;
}

const pad = (value: number) => String(value).padStart(2, "0");
/** One fixed form keeps file times and embedded metadata comparable. */
export function formatInfoTime(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatInfoAge(value: number, now = Date.now()): string {
  const seconds = Math.floor((now - value) / 1000);
  if (seconds < 0) return "";
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  const days = Math.floor(seconds / 86400);
  if (days < 30) return `${days} 天前`;
  return days < 365 ? `${Math.floor(days / 30)} 个月前` : `${Math.floor(days / 365)} 年前`;
}

export function describePermissions(mode: string | undefined, readonly?: boolean): { symbolic: string; access: string } {
  if (mode === undefined) return { symbolic: "", access: readonly ? "只读" : "" };
  if (!/^[0-7]{1,4}$/.test(mode)) return { symbolic: "", access: mode === "只读" || readonly ? "只读" : mode };
  const bits = parseInt(mode, 8);
  const chars = Array.from({ length: 9 }, (_, index) => bits & (0o400 >> index) ? "rwx"[index % 3] : "-");
  for (const [flag, at, set, unset] of [[0o4000, 2, "s", "S"], [0o2000, 5, "s", "S"], [0o1000, 8, "t", "T"]] as const)
    if (bits & flag) chars[at] = chars[at] === "x" ? set : unset;
  const read = Boolean(bits & 0o400), write = Boolean(bits & 0o200) && !readonly;
  const access = read && write ? "可读写" : read ? "只读" : write ? "只写" : "无读写权限";
  return { symbolic: `${chars.join("")}（${mode}）`, access };
}

export function describeFileKind(name: string, directory: boolean): { label: string; icon: "folder" | "image" | "pdfFile" | "book" | "markdownFile" | "document" } {
  if (directory) return { label: "文件夹", icon: "folder" };
  const label = localFileTypeLabel({ name, directory });
  const kind = browserPreviewKind(name);
  const extension = localFileExtension(name);
  if (kind === "pdf") return { label: "PDF 文档", icon: "pdfFile" };
  if (kind === "epub") return { label: "EPUB 电子书", icon: "book" };
  if (kind === "image") return { label: label.endsWith("图像") ? label : `${extension.toUpperCase()} 图像`, icon: "image" };
  if (label === "Markdown") return { label: "Markdown 文档", icon: "markdownFile" };
  return { label: label === "Text" ? "纯文本" : label, icon: "document" };
}

export function textInfoRows(source: string, format?: LocalFileFormat): [string, string][] {
  const breaks = source.match(/\r\n|\r|\n/g)?.length ?? 0;
  const lines = breaks + (source && !/[\r\n]$/.test(source) ? 1 : 0);
  const rows: [string, string][] = [["行数", lines.toLocaleString("en-US")], ["字符数", Array.from(source).length.toLocaleString("en-US")]];
  if (format) {
    rows.push(["编码", (format.encoding ?? "utf-8").toUpperCase() + (format.bom ? "（含 BOM）" : "")]);
    if (breaks) rows.push(["换行符", format.lineEnding === "mixed" ? "混合" : format.lineEnding.toUpperCase()]);
  }
  return rows;
}
