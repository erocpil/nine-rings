import { createImageObjectUrl, revokeImageObjectUrl } from "../lib/local-files/image-object-url";
import { useContext, useEffect, useState } from "react";
import { DocumentResourceContext, type DocumentImageReader } from "../components/DocumentResourceContext";
import { useDocumentActive } from "../components/RetainedDocument";
import { readonlyImageSource } from "../lib/readonly-image-source";

export function useDocumentImage(source: string, visible = true) {
  const reader = useContext(DocumentResourceContext);
  const enabled = useDocumentActive() && visible && Boolean(source);
  const [image, setImage] = useState<{ source: string; reader: DocumentImageReader; url: string }>();
  const directSource = source.startsWith("nr-image://") ? "" : readonlyImageSource(source, document.baseURI);
  useEffect(() => {
    if (!enabled || !reader) return;
    let active = true;
    let ownedUrl: string | undefined;
    void (async () => {
      try {
        const resource = await reader(source);
        if (!active) return;
        if (resource instanceof Blob) ownedUrl = createImageObjectUrl(resource);
        setImage({ source, reader, url: ownedUrl ?? (typeof resource === "string" ? resource : directSource) });
      } catch {
        if (active) setImage({ source, reader, url: "" });
      }
    })();
    return () => {
      active = false;
      if (ownedUrl) revokeImageObjectUrl(ownedUrl);
      setImage(current => current?.reader === reader && current.source === source ? undefined : current);
    };
  }, [enabled, source, reader, directSource]);
  if (!enabled) return "";
  return reader ? image?.source === source && image.reader === reader ? image.url : "" : directSource;
}
