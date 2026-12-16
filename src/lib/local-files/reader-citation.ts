type Position =
  | { format: "PDF"; page: number; label?: string }
  | { format: "EPUB"; chapter: number; title?: string; page?: number };

const singleLine = (text: string | undefined, length: number) =>
  text?.replace(/[\s\u202a-\u202e\u2066-\u2069]+/gu, " ").trim().slice(0, length);

/** Citations are plain text. Do not include grants, absolute paths or book URLs. */
export function readerCitation(filename: string | undefined, position: Position) {
  const name = singleLine(filename?.split(/[\\/]/).pop(), 512) || position.format;
  if (position.format === "PDF") {
    const label = singleLine(position.label, 80);
    return `${name} · 第 ${position.page} 页` +
      (label && label !== String(position.page) ? `（${label}）` : "");
  }
  const title = singleLine(position.title, 180);
  return [name, `第 ${position.chapter} 章`, title, position.page && `本章第 ${position.page} 页`]
    .filter(Boolean).join(" · ");
}
