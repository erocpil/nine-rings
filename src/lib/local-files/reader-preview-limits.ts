export const PDF_PREVIEW_LIMIT_MIB = 250;
export const EPUB_PREVIEW_LIMIT_MIB = 100;

export function checkReaderPreviewSize(mime: string, bytes: number) {
  const limit = mime === "application/pdf" ? PDF_PREVIEW_LIMIT_MIB
    : mime === "application/epub+zip" ? EPUB_PREVIEW_LIMIT_MIB
      : mime === "application/zip" ? 32 : undefined;
  if (limit !== undefined && bytes > limit * 1024 * 1024) {
    const format = mime === "application/pdf" ? "PDF" : mime === "application/epub+zip" ? "EPUB" : "ZIP";
    throw new Error(`${format} 内置预览最多 ${limit} MiB，请使用系统应用打开`);
  }
}
