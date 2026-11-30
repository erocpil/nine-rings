import { useContext } from "react";
import { DocumentResourceContext } from "../components/DocumentResourceContext";

export function useDocumentExportImages() {
  return useContext(DocumentResourceContext) ?? undefined;
}
