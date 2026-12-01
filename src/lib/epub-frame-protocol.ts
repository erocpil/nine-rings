import type { PreviewSearchOptions } from "./local-files/browser-preview";

export const epubFrameType = "nine-rings:isolated-epub";
export type EpubFrameResource = Blob | string;
export type EpubFrameChapter = { html: string; resources: EpubFrameResource[] };
export type EpubFrameSearch = { query: string; occurrence: number; options?: PreviewSearchOptions };
export type EpubFramePosition = { top: number; fragment?: string; search?: EpubFrameSearch };
export type EpubFrameCommand =
  | { type: "render"; chapter: EpubFrameChapter; position: EpubFramePosition; reflow: boolean }
  | { type: "seek"; position: EpubFramePosition }
  | { type: "search"; search: EpubFrameSearch };
export type EpubFrameEvent =
  | { type: "ready"; top: number }
  | { type: "scroll"; top: number }
  | { type: "link"; href: string; note: boolean }
  | { type: "key"; action: "find" | "chapter" | "escape" | "previous" | "next" | "previous-match" | "next-match" };
