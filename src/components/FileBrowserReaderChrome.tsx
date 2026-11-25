import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import {
  isPinnedReaderPanel,
  MAX_READER_PANEL_WIDTH,
  MIN_READER_PANEL_WIDTH,
  normalizeReaderPanelWidth,
  readReaderPanelLayout,
  saveReaderPanelLayout,
  type PinnedReaderPanel,
} from "../lib/local-files/reader-panel-layout";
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

const MIN_READING_WIDTH = 420;
const SEPARATOR_WIDTH = 8;

export interface PreviewReaderHeader {
  title: ReactNode;
  fileActions: ReactNode;
  focusActions: ReactNode;
  close: ReactNode;
}

export function FileBrowserReaderSizeControls({
  label,
  value,
  onChange,
  decrease,
  increase,
  decrementLabel,
  incrementLabel,
  disabled,
  children,
}: {
  label: string;
  value: string | number;
  onChange(value: string): void;
  decrease?: () => void;
  increase?: () => void;
  decrementLabel: string;
  incrementLabel: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="file-browser-reader-size">
      <button
        type="button"
        className="btn-icon"
        aria-label={decrementLabel}
        title={decrementLabel}
        disabled={!decrease || disabled}
        onClick={decrease}
      >
        <ToolbarIcon name="minus" />
      </button>
      <select
        aria-label={label}
        title={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
      <button
        type="button"
        className="btn-icon"
        aria-label={incrementLabel}
        title={incrementLabel}
        disabled={!increase || disabled}
        onClick={increase}
      >
        <ToolbarIcon name="plus" />
      </button>
    </div>
  );
}

export function FileBrowserReaderChrome({
  format,
  header,
  hidden,
  panel,
  onPanel,
  navigation,
  sizing,
  history,
  outline,
  outlineActions,
  bookmarks,
  search,
  settings,
  dockSettings,
  focusMode,
  children,
}: {
  format: "PDF" | "EPUB";
  header: PreviewReaderHeader;
  hidden?: boolean;
  panel: PreviewReaderPanel | null;
  onPanel(panel: PreviewReaderPanel | null): void;
  navigation: ReactNode;
  sizing: ReactNode;
  history: ReactNode;
  outline?: (close: () => void, visible: boolean) => ReactNode;
  outlineActions?: ReactNode;
  bookmarks: ReactNode;
  search: ReactNode;
  settings: ReactNode;
  dockSettings?: BrowserSettingsStore;
  focusMode?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const bar = useRef<HTMLElement>(null);
  const activePanel = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; start: number; width: number }>();
  const [layout, setLayout] = useState(() =>
    readReaderPanelLayout(dockSettings),
  );
  const [availableWidth, setAvailableWidth] = useState(0);
  const [dragWidth, setDragWidth] = useState<number>();
  const [notice, setNotice] = useState("");
  const maxWidth = Math.min(
    MAX_READER_PANEL_WIDTH,
    availableWidth - MIN_READING_WIDTH - SEPARATOR_WIDTH,
  );
  const canPin = Boolean(
    dockSettings && !focusMode && !hidden && maxWidth >= MIN_READER_PANEL_WIDTH,
  );
  const pinned = canPin
    ? layout.panels.filter((key) => key !== "outline" || outline)
    : [];
  const shownPinned = pinned.filter(
    (key) => !layout.hiddenPanels?.includes(key),
  );
  const docked = shownPinned.length > 0;
  const width = Math.min(layout.width, maxWidth);
  const updateLayout = (next: typeof layout) => {
    if (!dockSettings) return;
    setLayout(next);
    try {
      saveReaderPanelLayout(dockSettings, next);
      setNotice("");
    } catch {
      setNotice("无法保存阅读面板布局。");
    }
  };
  useLayoutEffect(() => {
    if (!dockSettings || !stage.current) return;
    const surface = stage.current;
    const measure = () => setAvailableWidth(surface.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    measure();
    return () => observer.disconnect();
  }, [dockSettings]);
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
  const floatingBecamePinned = Boolean(
    panel && isPinnedReaderPanel(panel) && pinned.includes(panel),
  );
  useLayoutEffect(() => {
    if (floatingBecamePinned) onPanel(null);
  }, [floatingBecamePinned, onPanel]);
  const focusToggle = (key: PreviewReaderPanel | null) => {
    bar.current
      ?.querySelector<HTMLElement>(`[data-preview-panel-toggle="${key}"]`)
      ?.focus({ preventScroll: true });
  };
  const close = () => {
    onPanel(null);
    focusToggle(panel);
  };
  const unpin = (key: PinnedReaderPanel) =>
    updateLayout({
      ...layout,
      panels: layout.panels.filter((item) => item !== key),
      hiddenPanels: layout.hiddenPanels?.filter((item) => item !== key),
    });
  const togglePinned = (key: PinnedReaderPanel) => {
    const hiddenPanels = layout.hiddenPanels ?? [];
    const next = hiddenPanels.includes(key)
      ? hiddenPanels.filter((item) => item !== key)
      : [...hiddenPanels, key];
    updateLayout({ ...layout, hiddenPanels: next });
  };
  const setWidth = (next: number) =>
    updateLayout({
      ...layout,
      width: normalizeReaderPanelWidth(Math.min(maxWidth, next)),
    });
  const outlinePinned = pinned.includes("outline");
  const contents = {
    outline: outline?.(
      outlinePinned ? () => {} : close,
      !hidden &&
        (outlinePinned ? shownPinned.includes("outline") : panel === "outline"),
    ),
    bookmarks,
    search,
    settings,
  };
  const available = (key: PreviewReaderPanel) =>
    Boolean(key === "outline" ? outline : contents[key]);
  const toggleButton = ({ key, label, icon }: (typeof panels)[number]) => {
    const isPinned = pinned.some((item) => item === key);
    return (
      <button
        key={key}
        type="button"
        className="btn-icon"
        aria-label={`${format} ${label}`}
        title={label}
        aria-expanded={
          isPinned ? shownPinned.some((item) => item === key) : panel === key
        }
        aria-controls={available(key) ? `${id}-${key}` : undefined}
        data-preview-panel-toggle={key}
        disabled={!available(key)}
        onClick={() => {
          if (isPinned && isPinnedReaderPanel(key)) togglePinned(key);
          else onPanel(panel === key ? null : key);
        }}
      >
        <ToolbarIcon name={icon} />
      </button>
    );
  };
  return (
    <div
      className="file-browser-reader-frame"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !panel ||
          hidden
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header
        ref={bar}
        className="file-browser-reader-bar"
        aria-label={`${format} 阅读栏`}
      >
        <div
          className="file-browser-reader-bar-layout"
          data-tools-hidden={hidden || undefined}
        >
          <div className="file-browser-reader-heading">{header.title}</div>
          {!hidden && (
            <div className="file-browser-reader-middle">
              <div className="file-browser-reader-step">{navigation}</div>
              {sizing}
            </div>
          )}
          <div className="file-browser-reader-end">
            {!hidden && (
              <div className="file-browser-reader-tools">
                {history}
                {panels.map(toggleButton)}
              </div>
            )}
            <div className="file-browser-reader-actions">
              {!focusMode && header.fileActions}
              {header.focusActions}
              {!focusMode && header.close}
            </div>
          </div>
        </div>
      </header>
      <div
        ref={stage}
        className="file-browser-reader-stage"
        data-docked={docked || undefined}
        data-dockable={Boolean(dockSettings) || undefined}
        style={
          {
            "--reader-dock-width": `${width}px`,
            "--reader-drag-width":
              dragWidth === undefined ? undefined : `${dragWidth}px`,
          } as CSSProperties
        }
      >
        <div className="file-browser-reader-content">{children}</div>
        {docked && (
          <div
            role="separator"
            tabIndex={0}
            aria-label="阅读侧栏宽度"
            aria-orientation="vertical"
            aria-valuemin={MIN_READER_PANEL_WIDTH}
            aria-valuemax={maxWidth}
            aria-valuenow={width}
            className="file-browser-reader-divider"
            onKeyDown={(event) => {
              if (
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              setWidth(width + (event.key === "ArrowRight" ? 16 : -16));
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = {
                pointer: event.pointerId,
                start: event.clientX,
                width,
              };
            }}
            onPointerMove={(event) => {
              const state = drag.current;
              if (state?.pointer !== event.pointerId) return;
              setDragWidth(
                normalizeReaderPanelWidth(
                  Math.min(maxWidth, state.width + event.clientX - state.start),
                ),
              );
            }}
            onPointerUp={(event) => {
              const state = drag.current;
              if (state?.pointer !== event.pointerId) return;
              drag.current = undefined;
              if (Math.abs(state.start - event.clientX) >= 2)
                setWidth(state.width + event.clientX - state.start);
              setDragWidth(undefined);
            }}
            onLostPointerCapture={() => {
              drag.current = undefined;
              setDragWidth(undefined);
            }}
          />
        )}
        {dragWidth !== undefined && docked && (
          <div className="file-browser-reader-drag-guide" aria-hidden="true" />
        )}
        <div className="file-browser-reader-panels">
          {panels
            .filter(({ key }) => available(key))
            .map(({ key, label }) => {
              const isPinned = pinned.some((item) => item === key);
              const visible = isPinned
                ? shownPinned.some((item) => item === key)
                : panel === key;
              return (
                <div
                  key={key}
                  id={`${id}-${key}`}
                  ref={panel === key ? activePanel : undefined}
                  hidden={hidden || !visible}
                  className="file-browser-reader-panel"
                  data-pinned={isPinned || undefined}
                  style={
                    isPinned
                      ? { order: pinned.findIndex((item) => item === key) }
                      : undefined
                  }
                  data-reader-panel={key}
                  tabIndex={-1}
                  role="region"
                  aria-label={`${format} ${label}面板`}
                >
                  <div className="file-browser-reader-panel-heading">
                    {isPinnedReaderPanel(key) ? (
                      <button
                        type="button"
                        className="file-browser-reader-panel-title"
                        aria-label={`隐藏 ${format} ${label}`}
                        title={`隐藏${label}`}
                        onClick={() => {
                          if (isPinned) {
                            togglePinned(key);
                            focusToggle(key);
                          } else close();
                        }}
                      >
                        {label}
                      </button>
                    ) : (
                      <strong>{label}</strong>
                    )}
                    {key === "outline" && outlineActions}
                    {canPin && isPinnedReaderPanel(key) && (
                      <button
                        type="button"
                        className="btn-icon"
                        aria-pressed={isPinned}
                        aria-label={`${isPinned ? "取消固定" : "固定"} ${format} ${label}`}
                        onClick={() => {
                          if (isPinned) {
                            unpin(key);
                            onPanel(key);
                          } else {
                            updateLayout({
                              ...layout,
                              panels: [...layout.panels, key],
                            });
                            onPanel(null);
                          }
                        }}
                      >
                        <ToolbarIcon name="pin" />
                      </button>
                    )}
                    {!isPinnedReaderPanel(key) && (
                      <button
                        type="button"
                        className="btn-icon"
                        aria-label={`关闭 ${format} ${label}`}
                        title={`关闭${label}`}
                        onClick={close}
                      >
                        <ToolbarIcon name="close" />
                      </button>
                    )}
                  </div>
                  {contents[key]}
                </div>
              );
            })}
        </div>
        {notice && (
          <p className="file-browser-reading-notice" role="status">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
