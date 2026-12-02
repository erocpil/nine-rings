import { lazy, Suspense, useCallback, useState, type ReactNode } from "react";
import { DocumentImageViewerContext } from "./DocumentResourceContext";
import type { ViewedImage } from "../lib/image-library/viewer-request";

const ImageViewer = lazy(() => import("./ImageViewerDialog").then(module => ({ default: module.ImageViewer })));

export function DocumentImageViewerProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<{ image: ViewedImage; images: readonly ViewedImage[] }>();
  const open = useCallback((image: ViewedImage, images: readonly ViewedImage[] = [image]) => {
    setRequest({ image, images });
  }, []);
  return <DocumentImageViewerContext.Provider value={open}>
    {children}
    {request && <Suspense fallback={null}>
      <ImageViewer initial={request.image} images={request.images} documentOnly onClose={() => setRequest(undefined)} />
    </Suspense>}
  </DocumentImageViewerContext.Provider>;
}
