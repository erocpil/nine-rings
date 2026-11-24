import { ToolbarIcon } from "./ToolbarIcon";
import type { useDocumentPreview } from "../hooks/useDocumentPreview";

export function DocumentPreviewControls({
  state,
  iconButtons = false,
}: {
  state: ReturnType<typeof useDocumentPreview>;
  iconButtons?: boolean;
}) {
  return (
    <>
      <button
        type="button"
        className={`document-preview-toggle ${iconButtons ? "btn-icon" : "markdown-view-toggle"}`}
        title="并排预览"
        aria-label="并排预览"
        aria-pressed={state.preview}
        onClick={() => state.setPreview(!state.preview)}
      >
        <ToolbarIcon name="panel" />
      </button>
      {state.preview &&
        (iconButtons ? (
          <button
            type="button"
            className="btn-icon document-preview-sync-toggle"
            title="同步滚动"
            aria-label="同步滚动"
            aria-pressed={state.sync}
            onClick={() => state.setSync(!state.sync)}
          >
            <ToolbarIcon name="scrollSync" />
          </button>
        ) : (
          <label className="markdown-preview-sync">
            <input
              type="checkbox"
              checked={state.sync}
              onChange={(event) => state.setSync(event.target.checked)}
            />
            同步滚动
          </label>
        ))}
    </>
  );
}
