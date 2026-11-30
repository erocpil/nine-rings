import { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { EditorState } from "@codemirror/state";
import { DocumentSourceSurface } from "../../../src/components/DocumentSourceSurface";
import { LocalMarkdownWorkspace, type LocalRenderedFlush } from "../../../src/components/LocalMarkdownWorkspace";
import { useEditorCommandShortcuts } from "../../../src/hooks/useEditorCommandShortcuts";
import { PanelPreferencesContext } from "../../../src/components/PanelPreferencesContext";
import { createMemoryPanelPreferences } from "../../../src/lib/panel-preferences";
import { MarkdownSplitPreview } from "../../../src/components/MarkdownSplitPreview";
import { SourceNavigationDocument } from "../../../src/lib/markdown-source-navigation";
import type { SourceEditorHandle } from "../../../src/lib/source-editor-handle";
import "../../../src/styles.css";
import "../../../src/styles/local-files.css";

function EditorHost() {
  const [source, setSource] = useState("# Portable editor\n\nInitial text.\n");
  const [rendered, setRendered] = useState(false);
  const [split, setSplit] = useState(false);
  const revision = useMemo(() => new SourceNavigationDocument(source), [source]);
  const [readonly, setReadonly] = useState(false);
  const [error, setError] = useState("");
  const flush = useRef<LocalRenderedFlush | null>(null);
  const session = useRef<EditorState | null>(null);
  const areaRef = useRef<SourceEditorHandle | null>(null);
  useEditorCommandShortcuts(cause => setError(String(cause)));

  return <main className="local-file-view" style={{ height: "100dvh" }}>
    <div>
      <button type="button" onClick={() => { flush.current?.flush(); setRendered(!rendered); }}>
        {rendered ? "Show source" : "Show Markdown"}
      </button>
      {!rendered && <button type="button" aria-pressed={split} onClick={() => setSplit(!split)}>Split preview</button>}
      <label><input type="checkbox" checked={readonly} onChange={event => setReadonly(event.target.checked)} />Read only</label>
    </div>
    {error && <p role="alert">{error}</p>}
    {rendered ? <LocalMarkdownWorkspace
      identity="embedded-editor"
      title="Embedded editor"
      source={source}
      active
      readonly={readonly}
      focusMode={false}
      fontSize={16}
      vimModeEnabled={false}
      useCustomContextMenu
      showStatusBlockNumber
      highlightActiveLine
      showLineNumbers
      showStatusBar
      defaultCodeBlockWrap
      cjkLatinSpacing={false}
      readonlyHeadingFoldInFocusMode={false}
      bookmarks={[]}
      onBookmarksChange={() => {}}
      onSourceChange={setSource}
      onPending={() => {}}
      onRegisterFlush={value => { flush.current = value; }}
      onError={setError}
      saveStatus="clean"
      pdfExport={false}
      titleActions={null}
      viewToggle={null}
    /> : <DocumentSourceSurface editor={{
      value: source, readonly, onChange: setSource, fontSize: 16,
      documentLanguage: "markdown", highlightActiveLine: true, showLineNumbers: true, showStatusBar: true,
      saveStatus: "clean", session, areaRef,
    }} renderContent={editor => <MarkdownSplitPreview revision={revision} sourceEditor={null}
      live={false} enabled={split} sync={false} fontSize={16} quickSourceLimit={100000}>{editor}</MarkdownSplitPreview>} />}
  </main>;
}

createRoot(document.getElementById("editor-host")!).render(
  <PanelPreferencesContext.Provider value={createMemoryPanelPreferences()}>
    <EditorHost />
  </PanelPreferencesContext.Provider>,
);
