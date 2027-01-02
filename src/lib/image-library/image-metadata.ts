export interface ImageMetadata {
  format?: string;
  width?: number;
  height?: number;
  /** Container extent before rotation transforms that EXIF does not describe. */
  extent?: { width: number; height: number };
  rows: [string, string][];
}
const enums: Record<number, Record<string, string>> = {
  0x103: { 1: "无压缩", 5: "LZW", 6: "JPEG", 7: "JPEG", 8: "Deflate", 32773: "PackBits" },
  0x8822: { 1: "手动", 2: "程序自动", 3: "光圈优先", 4: "快门优先", 5: "创意程序", 6: "运动程序", 7: "人像", 8: "风景" },
  0x9207: { 1: "平均测光", 2: "中央重点测光", 3: "点测光", 4: "多点测光", 5: "评价测光", 6: "局部测光" },
  0xa402: { 0: "自动曝光", 1: "手动曝光", 2: "自动包围曝光" },
  0xa403: { 0: "自动", 1: "手动" },
};
const PNG_TEXT: Record<string, string> = {
  Title: "标题", Author: "作者", Description: "描述", Copyright: "版权",
  "Creation Time": "拍摄时间", Software: "软件", Source: "来源设备", Comment: "备注",
};
/** Bounded header/EXIF reader. Offsets are checked; metadata is text, never HTML. */
export function parseImageMetadata(buffer: ArrayBuffer): ImageMetadata {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const result: ImageMetadata = { rows: [] };
  const has = (offset: number, length: number) =>
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    length >= 0 &&
    offset + length <= bytes.length;
  const text = (offset: number, length: number) =>
    new TextDecoder()
      .decode(bytes.subarray(offset, offset + length))
      .replace(/\0.*$/s, "")
      .trim();
  const exif = (base: number, length: number) => {
    if (!has(base, length) || length < 8) return;
    const little = text(base, 2) === "II";
    if (!little && text(base, 2) !== "MM") return;
    const u16 = (offset: number) => view.getUint16(base + offset, little);
    const u32 = (offset: number) => view.getUint32(base + offset, little);
    const inside = (offset: number, size: number) =>
      offset >= 0 && offset + size <= length;
    if (u16(2) !== 42) return;
    const labels: Record<number, string> = {
      0x10e: "描述",
      0x10f: "相机品牌",
      0x110: "相机型号",
      0x112: "EXIF 方向",
      0x11a: "水平分辨率",
      0x11b: "垂直分辨率",
      0x128: "分辨率单位",
      0x131: "软件",
      0x132: "图像时间",
      0x13b: "作者",
      0x8298: "版权",
      0x829a: "曝光时间（秒）",
      0x829d: "光圈 F",
      0x8822: "曝光程序",
      0x8827: "ISO",
      0x9003: "拍摄时间",
      0x9004: "数字化时间",
      0x9011: "拍摄时区",
      0x9204: "曝光补偿",
      0x9207: "测光模式",
      0x9209: "闪光灯标记",
      0x920a: "焦距（mm）",
      0xa001: "EXIF 色彩空间",
      0xa002: "EXIF 宽度",
      0xa003: "EXIF 高度",
      0xa402: "曝光模式",
      0xa403: "白平衡",
      0xa405: "等效焦距（mm）",
      0xa433: "镜头品牌",
      0xa434: "镜头型号",
    };
    const pending = [u32(4)];
    const seen = new Set<number>();
    let entries = 0;
    while (pending.length && entries < 256 && seen.size < 4) {
      const offset = pending.shift()!;
      if (seen.has(offset) || !inside(offset, 2)) continue;
      seen.add(offset);
      const count = Math.min(u16(offset), 128);
      for (let i = 0; i < count && entries++ < 256; i++) {
        const at = offset + 2 + i * 12;
        if (!inside(at, 12)) break;
        const tag = u16(at),
          type = u16(at + 2),
          count = u32(at + 4);
        if (tag === 0x8769) {
          pending.push(u32(at + 8));
          continue;
        }
        if (tag === 0x8825) {
          result.rows.push(["GPS 信息", "包含 GPS 标签"]);
          continue;
        }
        // TIFF files keep their pixel layout in the same directory.
        if (result.format === "TIFF" && seen.size === 1 && (type === 3 || type === 4) && inside(at + 8, 4)) {
          const location = type === 3 && count > 2 ? u32(at + 8) : at + 8;
          if (!inside(location, 4)) continue;
          const number = type === 3 ? u16(location) : u32(location);
          if (tag === 0x100) result.width = number;
          if (tag === 0x101) result.height = number;
          if (tag === 0x102) result.rows.push(["每通道位深", String(number)]);
          if (tag === 0x103) result.rows.push(["压缩", enums[tag][number] ?? String(number)]);
        }
        if (!labels[tag]) continue;
        const sizes: Record<number, number> = {
          1: 1,
          2: 1,
          3: 2,
          4: 4,
          5: 8,
          9: 4,
          10: 8,
        };
        const size = sizes[type] * count;
        if (!size || size > 4096) continue;
        const location = size <= 4 ? at + 8 : u32(at + 8);
        if (!inside(location, size)) continue;
        let value: string;
        if (type === 2) value = text(base + location, size);
        else if (type === 3) value = String(u16(location));
        else if (type === 4) value = String(u32(location));
        else if (type === 5 || type === 10) {
          const numerator =
            type === 10
              ? view.getInt32(base + location, little)
              : u32(location);
          const denominator =
            type === 10
              ? view.getInt32(base + location + 4, little)
              : u32(location + 4);
          if (!denominator) continue;
          value = Number((numerator / denominator).toFixed(5)).toString();
          if (tag === 0x829a && numerator > 0 && denominator > numerator)
            value = `${numerator}/${denominator}`;
        } else continue;
        if (tag === 0x112)
          value =
            (
              {
                1: "1 · 正常",
                2: "2 · 水平镜像",
                3: "3 · 旋转 180°",
                4: "4 · 垂直镜像",
                5: "5 · 转置",
                6: "6 · 顺时针 90°",
                7: "7 · 转置镜像",
                8: "8 · 逆时针 90°",
              } as Record<string, string>
            )[value] ?? value;
        if (tag === 0x128)
          value =
            ({ 2: "英寸", 3: "厘米" } as Record<string, string>)[value] ??
            value;
        if (tag === 0xa001)
          value =
            ({ 1: "sRGB", 65535: "未校准" } as Record<string, string>)[value] ??
            value;
        if (enums[tag]) {
          if (!enums[tag][value]) continue;
          value = enums[tag][value];
        }
        if (value) result.rows.push([labels[tag], value]);
      }
    }
  };
  try {
    if (has(0, 26) && bytes[0] === 137 && text(1, 3) === "PNG") {
      result.format = "PNG";
      result.width = view.getUint32(16);
      result.height = view.getUint32(20);
      result.rows.push(
        ["每通道位深", String(bytes[24])],
        [
          "颜色类型",
          (
            {
              0: "灰度",
              2: "RGB",
              3: "索引色",
              4: "灰度 + Alpha",
              6: "RGBA",
            } as Record<number, string>
          )[bytes[25]] ?? String(bytes[25]),
        ],
      );
      let at = 8,
        chunks = 0;
      while (has(at, 12) && chunks++ < 256) {
        const size = view.getUint32(at);
        if (!has(at + 8, size + 4)) break;
        const kind = text(at + 4, 4);
        if (kind === "pHYs" && size >= 9)
          result.rows.push([
            "像素密度",
            `${view.getUint32(at + 8)} × ${view.getUint32(at + 12)} ${bytes[at + 16] === 1 ? "像素/米" : "（相对）"}`,
          ]);
        if (kind === "sRGB") result.rows.push(["色彩空间", "sRGB"]);
        if (kind === "iCCP")
          result.rows.push(["ICC 配置", text(at + 8, Math.min(size, 80))]);
        if (kind === "acTL" && size >= 8)
          result.rows.push(["动画帧数", String(view.getUint32(at + 8))]);
        if (kind === "eXIf") exif(at + 8, size);
        if ((kind === "tEXt" || kind === "iTXt") && size <= 4096) {
          const key = text(at + 8, Math.min(size, 80));
          let start = at + 8 + key.length + 1;
          const end = at + 8 + size;
          if (kind === "iTXt") {
            // Skip compressed text, then the language and translated keyword.
            if (bytes[start] !== 0) start = end;
            else {
              start += 2;
              for (let field = 0; field < 2 && start < end; field++) {
                while (start < end && bytes[start]) start++;
                start++;
              }
            }
          }
          const label = Object.prototype.hasOwnProperty.call(PNG_TEXT, key) ? PNG_TEXT[key] : "";
          const value = label && start < end ? text(start, end - start) : "";
          if (value) result.rows.push([label, value]);
        }
        at += size + 12;
      }
    } else if (has(0, 10) && /^GIF8[79]a$/.test(text(0, 6))) {
      result.format = text(0, 6);
      result.width = view.getUint16(6, true);
      result.height = view.getUint16(8, true);
    } else if (has(0, 26) && text(0, 2) === "BM") {
      result.format = "BMP";
      result.width = Math.abs(view.getInt32(18, true));
      result.height = Math.abs(view.getInt32(22, true));
      if (has(28, 2))
        result.rows.push(["每像素位深", String(view.getUint16(28, true))]);
    } else if (has(0, 16) && text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
      result.format = "WebP";
      if (text(12, 4) === "VP8X" && has(20, 10)) {
        result.width = 1 + bytes[24] + bytes[25] * 256 + bytes[26] * 65536;
        result.height = 1 + bytes[27] + bytes[28] * 256 + bytes[29] * 65536;
        result.rows.push(
          ["透明通道", bytes[20] & 16 ? "有" : "无"],
          ["动画", bytes[20] & 2 ? "有" : "无"],
        );
      } else if (String.fromCharCode(...bytes.subarray(12, 16)) === "VP8 " && has(20, 10) && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
        result.width = view.getUint16(26, true) & 0x3fff;
        result.height = view.getUint16(28, true) & 0x3fff;
      } else if (text(12, 4) === "VP8L" && has(20, 5) && bytes[20] === 0x2f) {
        const bits = view.getUint32(21, true);
        result.width = (bits & 0x3fff) + 1;
        result.height = ((bits >>> 14) & 0x3fff) + 1;
      }
      let at = 12,
        chunks = 0;
      while (has(at, 8) && chunks++ < 256) {
        const size = view.getUint32(at + 4, true);
        if (!has(at + 8, size)) break;
        if (text(at, 4) === "EXIF") {
          const skip = size > 6 && text(at + 8, 6) === "Exif" ? 6 : 0;
          exif(at + 8 + skip, size - skip);
        }
        at += 8 + size + (size & 1);
      }
    } else if (has(0, 8) && (text(0, 2) === "II" || text(0, 2) === "MM") && view.getUint16(2, bytes[0] === 73) === 42) {
      result.format = "TIFF";
      exif(0, bytes.length);
    } else if (has(0, 16) && text(4, 4) === "ftyp") {
      const brands = String.fromCharCode(...bytes.subarray(8, Math.min(view.getUint32(0), bytes.length, 256)));
      const format = /avi[fs]/.test(brands) ? "AVIF" : /hei[cxms]|hev[cx]|mif1|msf1/.test(brands) ? "HEIF" : "";
      if (format) {
        result.format = format;
        const find = (pattern: number[], from: number) => {
          for (let at = bytes.indexOf(pattern[0], from); at >= 0 && has(at, pattern.length); at = bytes.indexOf(pattern[0], at + 1))
            if (pattern.every((byte, i) => bytes[at + i] === byte)) return at;
          return -1;
        };
        const code = (value: string) => Array.from(value, char => char.charCodeAt(0));
        // Tiled photos list several extents; the largest is the full image.
        for (let at = find(code("ispe"), 0), n = 0; at >= 4 && n < 64 && has(at, 16); at = find(code("ispe"), at + 4), n++) {
          if (view.getUint32(at - 4) !== 20) continue;
          const width = view.getUint32(at + 8), height = view.getUint32(at + 12);
          if (width * height > (result.extent ? result.extent.width * result.extent.height : 0)) result.extent = { width, height };
        }
        // The Exif item starts with a 4-byte offset to its TIFF header.
        const item = find([0, 0, 0, 6, ...code("Exif\0\0")], 12);
        if (item >= 0) exif(item + 10, Math.min(bytes.length - item - 10, 1024 * 1024));
      }
    } else if (has(0, 2) && bytes[0] === 255 && bytes[1] === 216) {
      result.format = "JPEG";
      let at = 2,
        markers = 0;
      while (has(at, 4) && markers++ < 256) {
        if (bytes[at] !== 255) break;
        const marker = bytes[at + 1];
        if (marker === 218 || marker === 217) break;
        const size = view.getUint16(at + 2);
        if (size < 2 || !has(at + 2, size)) break;
        if (
          [
            192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
          ].includes(marker) &&
          size >= 8
        ) {
          result.height = view.getUint16(at + 5);
          result.width = view.getUint16(at + 7);
          result.rows.push(
            ["每通道位深", String(bytes[at + 4])],
            ["编码", marker === 194 ? "渐进式 JPEG" : "JPEG"],
          );
        }
        if (marker === 225 && text(at + 4, 6) === "Exif")
          exif(at + 10, size - 8);
        if (marker === 226 && text(at + 4, 12) === "ICC_PROFILE")
          result.rows.push(["ICC 配置", "内嵌配置文件"]);
        at += size + 2;
      }
    }
  } catch {
    /* Corrupt metadata never prevents viewing the image. */
  }
  return result;
}

export const IMAGE_METADATA_BYTES = 2 * 1024 * 1024;

/** Read the bounded header, following WebP metadata stored after the pixels. */
export async function readImageMetadata(blob: Blob): Promise<ImageMetadata> {
  const head = await blob.slice(0, IMAGE_METADATA_BYTES).arrayBuffer();
  const result = parseImageMetadata(head);
  if (result.format !== "WebP" || blob.size <= IMAGE_METADATA_BYTES) return result;
  const ascii = (buffer: ArrayBuffer, at: number) => String.fromCharCode(...new Uint8Array(buffer, at, 4));
  let at = 12;
  for (let chunks = 0; at + 8 <= blob.size && chunks < 256; chunks++) {
    const header = await blob.slice(at, at + 8).arrayBuffer();
    const size = new DataView(header).getUint32(4, true);
    if (ascii(header, 0) === "EXIF" && at + 8 + size > IMAGE_METADATA_BYTES && size <= IMAGE_METADATA_BYTES) {
      const chunk = await blob.slice(at, at + 8 + size).arrayBuffer();
      return { ...result, rows: [...result.rows, ...parseImageMetadata(await new Blob([head.slice(0, 12), chunk]).arrayBuffer()).rows] };
    }
    at += 8 + size + (size & 1);
  }
  return result;
}
