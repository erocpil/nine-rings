type Entry = [tag: number, value: string | number | [number, number]];

/** Little-endian TIFF with one root directory and an optional Exif directory. */
export function exifTiff(root: Entry[], exif: Entry[] = []): Uint8Array {
  const bytes = new Uint8Array(4096);
  const view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0]);
  view.setUint32(4, 8, true);
  let data = 1024;
  const directory = (at: number, entries: Entry[], child?: number) => {
    const all: Entry[] = child ? [...entries, [0x8769, child]] : entries;
    view.setUint16(at, all.length, true);
    all.forEach(([tag, value], index) => {
      const entry = at + 2 + index * 12;
      view.setUint16(entry, tag, true);
      const head = (type: number, count: number) => {
        view.setUint16(entry + 2, type, true);
        view.setUint32(entry + 4, count, true);
      };
      if (typeof value === "string") {
        const text = new TextEncoder().encode(value + "\0");
        head(2, text.length);
        if (text.length <= 4) bytes.set(text, entry + 8);
        else {
          view.setUint32(entry + 8, data, true);
          bytes.set(text, data);
          data += text.length;
        }
      } else if (Array.isArray(value)) {
        head(5, 1);
        view.setUint32(entry + 8, data, true);
        view.setUint32(data, value[0], true);
        view.setUint32(data + 4, value[1], true);
        data += 8;
      } else if (tag === 0x8769) {
        head(4, 1);
        view.setUint32(entry + 8, value, true);
      } else {
        head(3, 1);
        view.setUint16(entry + 8, value, true);
      }
    });
  };
  directory(8, root, exif.length ? 512 : undefined);
  if (exif.length) directory(512, exif);
  return bytes.slice(0, data);
}

export const sampleExif = () =>
  exifTiff(
    [
      [0x10f, "Acme"],
      [0x110, "Acme One"],
      [0x112, 1],
    ],
    [
      [0x829a, [1, 250]],
      [0x829d, [28, 10]],
      [0x8822, 3],
      [0x8827, 400],
      [0x9003, "2026:12:31 08:09:10"],
      [0x9209, 16],
      [0xa434, "50mm Prime"],
    ],
  );

export function concatBytes(...parts: (Uint8Array | number[] | string)[]) {
  const arrays = parts.map((part) =>
    typeof part === "string"
      ? Uint8Array.from(part, (char) => char.charCodeAt(0))
      : Uint8Array.from(part),
  );
  const result = new Uint8Array(arrays.reduce((sum, a) => sum + a.length, 0));
  let at = 0;
  for (const array of arrays) {
    result.set(array, at);
    at += array.length;
  }
  return result;
}

export function withJpegExif(jpeg: Uint8Array, tiff = sampleExif()) {
  const size = tiff.length + 8;
  return concatBytes(
    jpeg.subarray(0, 2),
    [255, 225, size >> 8, size & 255],
    "Exif\0\0",
    tiff,
    jpeg.subarray(2),
  );
}
