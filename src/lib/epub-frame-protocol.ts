import type { PreviewSearchOptions } from "./local-files/browser-preview";
import type { EpubTextAnchor, LocalEpubHighlight, LocalEpubLineMerge } from "./epub-library";

export const epubFrameType = "nine-rings:isolated-epub";
export type EpubFrameResource = Blob | string;
export type EpubFrameChapter = { html: string; resources: EpubFrameResource[] };
export type EpubFrameSearch = { query: string; occurrence: number; options?: PreviewSearchOptions };
export type EpubFramePosition = { top?: number; progress?: number; fragment?: string; search?: EpubFrameSearch };
export type EpubFrameDecorations = {
  search: EpubFrameSearch;
  highlights: LocalEpubHighlight[];
  targetId: string | null;
  reveal: "highlight" | "search" | null;
};
export type EpubFrameSelection = {
  anchor: Omit<EpubTextAnchor, "chapterPath">;
  lineMergeBoundary?: Pick<LocalEpubLineMerge, "left" | "right">;
};
export type EpubFrameCommand =
  | { type: "render"; chapter: EpubFrameChapter; position: EpubFramePosition; reflow: boolean; preserveTextAnchor?: boolean; decorations?: EpubFrameDecorations }
  | { type: "seek"; position: EpubFramePosition }
  | { type: "search"; search: EpubFrameSearch }
  | { type: "decorate"; decorations: EpubFrameDecorations }
  | { type: "clear-selection" }
  | { type: "ping"; request: number };
export type EpubFrameEvent =
  | { type: "ready"; top: number; progress: number }
  | { type: "scroll"; top: number; progress: number }
  | { type: "link"; href: string; note: boolean }
  | { type: "selection"; selection: EpubFrameSelection | null }
  | { type: "highlight"; id: string }
  | { type: "gesture"; action: "tap" | "swipe-left" | "swipe-right" }
  | { type: "key"; action: "find" | "chapter" | "escape" | "previous" | "next" | "previous-match" | "next-match" };
