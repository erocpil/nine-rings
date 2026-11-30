import { ProtectedNoteEditor } from "./ProtectedNoteEditor";
import { RenderedLinkMenu } from "./RenderedLinkMenu";
import { MarkdownDocumentView } from "./MarkdownDocumentView";
import { RenderedDocumentWorkspace, type NoteEditorProps } from "./RenderedDocumentWorkspace";
import { DocumentReferenceSearchContext } from "./DocumentReferenceSearchContext";
import { DocumentImageLibraryContext, DocumentImageWriterContext, DocumentResourceContext } from "./DocumentResourceContext";
import { api } from "../lib/api";
import { getImageBlob, storeImage } from "../lib/storage/db-images";
export type { NoteEditorProps, RenderedWorkspaceHost } from "./RenderedDocumentWorkspace";
export { RenderedDocumentWorkspace } from "./RenderedDocumentWorkspace";
const searchDocuments = () => api.docs.search({});
const readImage = async (source: string) => source.startsWith("nr-image://") ? getImageBlob(source) : null;

/** Database-only composition. File hosts import the rendered workspace directly. */
export function NoteEditor(props: NoteEditorProps) {
  return <DocumentImageLibraryContext.Provider value={true}><DocumentResourceContext.Provider value={readImage}><DocumentImageWriterContext.Provider value={storeImage}>
    <DocumentReferenceSearchContext.Provider value={searchDocuments}>
      <ProtectedNoteEditor props={props} render={next => <RenderedLinkMenu key={next.noteId} noteId={next.noteId} onOpenLinkedNote={next.onOpenLinkedNote}><MarkdownDocumentView props={next} render={current => <RenderedDocumentWorkspace {...current} />} /></RenderedLinkMenu>} />
    </DocumentReferenceSearchContext.Provider>
  </DocumentImageWriterContext.Provider></DocumentResourceContext.Provider></DocumentImageLibraryContext.Provider>;
}
