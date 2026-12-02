import { createContext, useContext } from "react";
import { blobToBase64 } from "../lib/storage/core";
import type { ViewedImage } from "../lib/image-library/viewer-request";

/** Resolve display resources without replacing their stored Markdown addresses.
 * The source adapter owns authorization, caching and URI lifetime. */
export type DocumentImageReader = (source: string) => Promise<string | Blob | null>;
export const DocumentResourceContext = createContext<DocumentImageReader | null>(null);

/** Independent file viewers must not resolve database-owned nr-image resources. */
export const DocumentImageLibraryContext = createContext(false);

export const DocumentImageViewerContext = createContext<((image: ViewedImage, images?: readonly ViewedImage[]) => void) | null>(null);

/** The host may store attachments separately. Standalone and protected
 * documents carry their own image bytes. */
export const DocumentImageWriterContext = createContext<((image: Blob) => Promise<string>) | null>(null);

export function useDocumentImageWriter(embed: boolean) {
  const writeImage = useContext(DocumentImageWriterContext);
  return embed ? blobToBase64 : writeImage ?? blobToBase64;
}
