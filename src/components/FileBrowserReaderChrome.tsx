import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ToolbarIcon } from "./ToolbarIcon";

export type PreviewReaderPanel =
  "outline" | "bookmarks" | "search" | "settings";
const panels = [
  { key: "outline", label: "目录", icon: "listChars" },
  { key: "bookmarks", label: "书签", icon: "bookmark" },
  { key: "search", label: "查找", icon: "search" },
  { key: "settings", label: "阅读设置", icon: "sliders" },
] as const;

export function usePreviewReaderPanels() {
  const [panel, setPanel] = useState<PreviewReaderPanel | null>(null);
  const live = useRef(panel);
  const change = (value: PreviewReaderPanel | null) => {
    live.current = value;
    setPanel(value);
  };
  return { panel, live, change };
}

/** Overlay the reading surface so the tools leave its geometry intact. */
export function FileBrowserReaderChrome({
  format,
  hidden,
  panel,
  onPanel,
  navigation,
  history,
  outline,
  bookmarks,
  search,
  settings,
}: {
  format: "PDF" | "EPUB";
  hidden?: boolean;
  panel: PreviewReaderPanel | null;
  onPanel(panel: PreviewReaderPanel | null): void;
  navigation: ReactNode;
  history: ReactNode;
  outline?: (close: () => void) => ReactNode;
  bookmarks: ReactNode;
  search: ReactNode;
  settings: ReactNode;
}) {
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const activePanel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (panel && !hidden) {
      const surface = activePanel.current;
      const target =
        surface?.querySelector<HTMLElement>(
          "input, [data-reader-initial-focus]",
        ) ?? surface;
      target?.focus({ preventScroll: true });
    }
  }, [panel, hidden]);
  const close = () => {
    onPanel(null);
    bar.current
      ?.querySelector<HTMLElement>(`[data-preview-panel-toggle="${panel}"]`)
      ?.focus({ preventScroll: true });
  };
  const contents = { outline: outline?.(close), bookmarks, search, settings };
  return (
    <div
      className="file-browser-reader-chrome"
      hidden={hidden}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !panel) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div ref={bar} className="file-browser-reader-bar">
        <div className="file-browser-reader-step">{navigation}</div>
        <div className="file-browser-reader-tools">
          {history}
          {panels.map(({ key, label, icon }) => (
            <button
              key={key}
              type="button"
              className="btn-icon"
              aria-label={`${format} ${label}`}
              title={label}
              aria-expanded={panel === key}
              aria-controls={`${id}-${key}`}
              data-preview-panel-toggle={key}
              disabled={!contents[key]}
              onClick={() => onPanel(panel === key ? null : key)}
            >
              <ToolbarIcon name={icon} />
            </button>
          ))}
        </div>
      </div>
      {panels
        .filter(({ key }) => contents[key])
        .map(({ key, label }) => (
          <div
            key={key}
            id={`${id}-${key}`}
            ref={panel === key ? activePanel : undefined}
            hidden={panel !== key}
            className="file-browser-reader-panel"
            data-reader-panel={key}
            tabIndex={-1}
            role="region"
            aria-label={`${format} ${label}面板`}
          >
            <div className="file-browser-reader-panel-heading">
              <strong>{label}</strong>
              <button
                type="button"
                className="btn-icon"
                aria-label={`关闭 ${format} ${label}`}
                title={`关闭${label}`}
                onClick={close}
              >
                <ToolbarIcon name="close" />
              </button>
            </div>
            {contents[key]}
          </div>
        ))}
    </div>
  );
}
