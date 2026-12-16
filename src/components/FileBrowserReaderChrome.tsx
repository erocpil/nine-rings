import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ReaderLocationCopy } from "./ReaderLocationCopy";
import { useDialogFocus } from "../hooks/useDialogFocus";
import { useMobileViewport } from "../hooks/useEdgeDrawer";
import { useDocumentDockPlacement } from "../hooks/useDocumentDockPlacement";
import type { DockPlacement } from "../hooks/useDocumentDockDrag";
import {
  dockPanelAtSide,
  dockSides,
  moveDockPanel,
  openDockPanel,
  removeDockPanel,
  visibleDockGroups,
  type DockPanel,
  type DockSide,
  type DocumentDockLayout,
} from "../lib/document-dock-layout";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import {
  DEFAULT_READER_PANEL_WIDTH,
  isPinnedReaderPanel,
  MAX_READER_PANEL_WIDTH,
  MIN_READER_PANEL_WIDTH,
  readReaderPanelLayout,
  readerDockWidthBudget,
  readerDockWidths,
  READER_DOCK_SIDE,
  resetReaderDock,
  saveReaderPanelLayout,
} from "../lib/local-files/reader-panel-layout";
import { CustomDocumentDock } from "./CustomDocumentDock";
import {
  DocumentDockDropPreview,
  DocumentDockEdgeTargets,
} from "./DocumentDockDropPreview";
import { DocumentDockWidthHandle } from "./DocumentDockWidthHandle";
import { NotesContextMenu } from "./NotesContextMenu";
import { ToolbarIcon } from "./ToolbarIcon";

export type PreviewReaderPanel = "outline" | "bookmark" | "search" | "settings";
const panels = [
  { key: "outline", label: "目录", icon: "listChars" },
  { key: "bookmark", label: "书签", icon: "bookmark" },
  { key: "search", label: "查找", icon: "search" },
  { key: "settings", label: "阅读设置", icon: "sliders" },
] as const;

export function usePreviewReaderPanels() {
  const [panel, setPanel] = useState<PreviewReaderPanel | null>(null);
  const live = useRef(panel);
  const change = useCallback((value: PreviewReaderPanel | null) => {
    live.current = value;
    setPanel(value);
  }, []);
  return { panel, live, change };
}

const labels = { outline: "目录", bookmark: "书签" };

export interface PreviewReaderHeader {
  filename?: string;
  title: ReactNode;
  context?: ReactNode;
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
  citation,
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
  citation?: string;
  outline?: (close: () => void, visible: boolean) => ReactNode;
  outlineActions?: ReactNode;
  bookmarks: (onNavigate: () => void) => ReactNode;
  search: ReactNode;
  settings: ReactNode;
  dockSettings?: BrowserSettingsStore;
  focusMode?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const bar = useRef<HTMLElement>(null);
  const readerContent = useRef<HTMLDivElement>(null);
  const activePanel = useRef<HTMLDivElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const mobile = useMobileViewport();
  const [hoverPanel, setHoverPanel] = useState<"outline" | "bookmark" | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();
  const cancelHoverTimer = useCallback(() => clearTimeout(hoverTimer.current), []);
  const [layout, setLayout] = useState(() =>
    readReaderPanelLayout(dockSettings),
  );
  const [availableWidth, setAvailableWidth] = useState(0);
  const [dragWidth, setDragWidth] = useState<{
    side: DockSide;
    width: number;
  }>();
  const [notice, setNotice] = useState("");
  const panelAvailable = (key: DockPanel) =>
    key === "outline" ? Boolean(outline) : key === "bookmark";
  const sideOf = (group: DocumentDockLayout["groups"][number]) =>
    group.side ?? READER_DOCK_SIDE;
  const fits = (next: DocumentDockLayout) => {
    const sides = new Set(
      next.groups
        .filter((group) => group.panels.some(panelAvailable))
        .map(sideOf),
    );
    const columns = Math.max(1, sides.size);
    return (
      readerDockWidthBudget(availableWidth, columns) >=
      columns * MIN_READER_PANEL_WIDTH
    );
  };
  const canPin = Boolean(dockSettings && !mobile && !focusMode && !hidden && fits(layout));
  const groups = canPin ? visibleDockGroups(layout, panelAvailable) : [];
  const sides = dockSides.filter((side) =>
    groups.some((group) => sideOf(group) === side),
  );
  const widths = readerDockWidths(layout, sides, availableWidth);
  const maxWidth = (side: DockSide) =>
    Math.min(
      MAX_READER_PANEL_WIDTH,
      readerDockWidthBudget(availableWidth, sides.length) -
        widths[side === "left" ? "right" : "left"],
    );
  const isPinned = (key: PreviewReaderPanel) =>
    canPin &&
    isPinnedReaderPanel(key) &&
    layout.groups.some((group) => group.panels.includes(key));
  const isShown = (key: PreviewReaderPanel) =>
    groups.some((group) => group.active === key);
  const displayPanel = panel ?? (!mobile && hoverPanel && !isPinned(hoverPanel) ? hoverPanel : null);
  const drawerOpen = Boolean(mobile && panel && !hidden);
  const endHover = useCallback(() => {
    cancelHoverTimer();
    setHoverPanel(null);
  }, [cancelHoverTimer]);
  const changeDock = (
    change: (
      current: DocumentDockLayout | undefined,
    ) => DocumentDockLayout | undefined,
  ) => {
    if (!dockSettings) return false;
    const next = change(layout);
    if (!next || next === layout) return false;
    setLayout(next);
    try {
      saveReaderPanelLayout(dockSettings, next);
      setNotice("");
    } catch {
      setNotice("无法保存阅读面板布局。");
    }
    return true;
  };
  const showPanel = (key: DockPanel, close = false) =>
    changeDock((current) => current && openDockPanel(current, key, close));
  const planMove = (from: DockPanel, destination: DockPlacement) =>
    destination.side
      ? dockPanelAtSide(layout, from, destination.side, READER_DOCK_SIDE)
      : moveDockPanel(
          layout,
          from,
          destination.panel,
          destination.drop,
          destination.tabPosition,
        );
  const { begin, target, hint, bindColumn, placementMenu } =
    useDocumentDockPlacement({
      root: stage,
      enabled: canPin,
      labels,
      canPlace: (from, destination) => {
        const next = planMove(from, destination);
        return next !== layout && fits(next);
      },
      movePanel: (from, destination) => {
        const next = planMove(from, destination);
        if (
          next !== layout &&
          fits(next) &&
          changeDock(() => next) &&
          panel === from
        )
          onPanel(null);
      },
      sideBounds: (from, side) => {
        if (!stage.current) return;
        const next = dockPanelAtSide(layout, from, side, READER_DOCK_SIDE);
        const nextSides = dockSides.filter((key) =>
          visibleDockGroups(next, panelAvailable).some(
            (group) => sideOf(group) === key,
          ),
        );
        const width = readerDockWidths(next, nextSides, availableWidth)[side];
        const rect = stage.current.getBoundingClientRect();
        return new DOMRect(
          side === "left" ? rect.left : rect.right - width,
          rect.top,
          width,
          rect.height,
        );
      },
    });
  const setWidth = (side: DockSide, next: number) => {
    const width = Math.round(next);
    if (width === widths[side]) return;
    const opposite = side === "left" ? "right" : "left";
    // When the window has compressed both sides, resize only the chosen one.
    changeDock(
      (current) =>
        current && {
          ...current,
          widths: {
            ...current.widths,
            ...(widths[opposite] && { [opposite]: widths[opposite] }),
            [side]: width,
          },
        },
    );
  };
  const reset = resetReaderDock(layout);
  const customized =
    dockSides.some(
      (side) =>
        (layout.widths?.[side] ?? DEFAULT_READER_PANEL_WIDTH) !==
        DEFAULT_READER_PANEL_WIDTH,
    ) ||
    layout.groups.some(
      (group, index) =>
        sideOf(group) !== READER_DOCK_SIDE ||
        group.weight !== 1 ||
        group.panels.length > 1 ||
        group.active !== reset.groups[index]?.active,
    );
  useLayoutEffect(() => {
    if (!dockSettings || !stage.current) return;
    const surface = stage.current;
    const measure = () => setAvailableWidth(surface.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    measure();
    return () => observer.disconnect();
  }, [dockSettings]);
  const floatingBecamePinned = Boolean(panel && isPinned(panel));
  useEffect(() => {
    endHover();
    return cancelHoverTimer;
  }, [cancelHoverTimer, endHover, hidden, mobile, panel]);
  useLayoutEffect(() => {
    if (floatingBecamePinned) onPanel(null);
  }, [floatingBecamePinned, onPanel]);
  useLayoutEffect(() => {
    if (panel && !mobile && !hidden && !floatingBecamePinned) {
      const surface = activePanel.current;
      const target =
        surface?.querySelector<HTMLElement>(
          "input, [data-reader-initial-focus]",
        ) ?? surface;
      target?.focus({ preventScroll: true });
    }
  }, [panel, mobile, hidden, floatingBecamePinned]);
  useLayoutEffect(() => {
    readerContent.current?.toggleAttribute("inert", drawerOpen);
    bar.current?.toggleAttribute("inert", drawerOpen);
  }, [drawerOpen]);
  useDialogFocus(activePanel, drawerOpen, activePanel, drawerTrigger, true);
  useEffect(() => {
    if (hidden || mobile || !isPinnedReaderPanel(displayPanel)) return;
    const document = stage.current?.ownerDocument;
    if (!document) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || bar.current?.contains(event.target) ||
        activePanel.current?.contains(event.target)) return;
      endHover();
      if (panel) onPanel(null);
    };
    const dismissHover = (event: KeyboardEvent) => {
      if (panel || event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role=dialog][aria-modal=true], dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      endHover();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("keydown", dismissHover, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("keydown", dismissHover, true);
    };
  }, [displayPanel, endHover, hidden, mobile, onPanel, panel]);
  const focusToggle = (key: PreviewReaderPanel | null) => {
    bar.current
      ?.querySelector<HTMLElement>(`[data-preview-panel-toggle="${key}"]`)
      ?.focus({ preventScroll: true });
  };
  const close = () => {
    endHover();
    onPanel(null);
    focusToggle(displayPanel);
  };
  const outlinePinned = isPinned("outline");
  const contents = {
    outline: outline?.(
      outlinePinned ? () => {} : close,
      !hidden && (outlinePinned ? isShown("outline") : displayPanel === "outline"),
    ),
    bookmark: bookmarks(isPinned("bookmark") ? () => {} : close),
    search,
    settings,
  };
  const available = (key: PreviewReaderPanel) =>
    Boolean(key === "outline" ? outline : contents[key]);
  const leaveHover = () => {
    cancelHoverTimer();
    if (!panel) hoverTimer.current = setTimeout(() => setHoverPanel(null), 220);
  };
  const toggleButton = ({ key, label, icon }: (typeof panels)[number]) => {
    const pinned = isPinned(key);
    return (
      <button
        key={key}
        type="button"
        className="btn-icon"
        aria-label={`${format} ${label}`}
        title={label}
        aria-expanded={pinned ? isShown(key) : displayPanel === key}
        aria-controls={
          available(key) &&
          (!pinned ||
            groups.some((group) => group.panels.some((item) => item === key)))
            ? `${id}-${key}`
            : undefined
        }
        data-preview-panel-toggle={key}
        disabled={!available(key)}
        onPointerEnter={(event) => {
          cancelHoverTimer();
          if (mobile || hidden || panel || pinned || event.pointerType !== "mouse" ||
              !isPinnedReaderPanel(key) || !available(key)) {
            if (hoverPanel) leaveHover();
            return;
          }
          hoverTimer.current = setTimeout(() => setHoverPanel(key), 180);
        }}
        onPointerLeave={leaveHover}
        onPointerDown={(event) => {
          if (isPinnedReaderPanel(key)) begin(key, event.nativeEvent);
        }}
        onClick={(event) => {
          if (mobile) drawerTrigger.current = event.currentTarget;
          endHover();
          if (pinned && isPinnedReaderPanel(key)) showPanel(key, isShown(key));
          else onPanel(panel === key ? null : key);
        }}
      >
        <ToolbarIcon name={icon} />
      </button>
    );
  };
  const renderPanel = (
    { key, label }: (typeof panels)[number],
    pinned: boolean,
  ) => (
    <div
      key={key}
      id={`${id}-${key}`}
      ref={!pinned && displayPanel === key ? activePanel : undefined}
      hidden={!pinned && (hidden || displayPanel !== key)}
      className="file-browser-reader-panel"
      data-pinned={pinned || undefined}
      data-reader-panel={key}
      data-hover-preview={!pinned && !panel && displayPanel === key || undefined}
      data-panel={isPinnedReaderPanel(key) ? key : undefined}
      tabIndex={-1}
      role={drawerOpen && panel === key ? "dialog" : "region"}
      aria-modal={drawerOpen && panel === key || undefined}
      aria-label={`${format} ${label}面板`}
      onPointerEnter={() => { if (!pinned && displayPanel === key) cancelHoverTimer(); }}
      onPointerLeave={() => { if (!pinned) leaveHover(); }}
    >
      <div
        className="file-browser-reader-panel-heading"
        data-dock-header={isPinnedReaderPanel(key) || undefined}
      >
        {isPinnedReaderPanel(key) && !mobile ? (
          <button
            type="button"
            className="file-browser-reader-panel-title"
            data-dock-title
            aria-label={`隐藏 ${format} ${label}`}
            title={`隐藏${label}`}
            onClick={() => {
              if (pinned) {
                showPanel(key, true);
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
            aria-pressed={pinned}
            aria-label={`${pinned ? "取消固定" : "固定"} ${format} ${label}`}
            onClick={() => {
              if (pinned) {
                changeDock(
                  (current) => current && removeDockPanel(current, key),
                );
                onPanel(key);
              } else {
                showPanel(key);
                onPanel(null);
                focusToggle(key);
              }
            }}
          >
            <ToolbarIcon name="pin" />
          </button>
        )}
        {(!isPinnedReaderPanel(key) || mobile) && (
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
      <div className="file-browser-reader-panel-body">{contents[key]}</div>
    </div>
  );
  const dockPanels = Object.fromEntries(
    panels
      .filter(({ key }) => isPinned(key))
      .map((item) => [item.key, renderPanel(item, true)]),
  );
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
          <div className="file-browser-reader-heading">{header.title}{header.context}</div>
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
                <ReaderLocationCopy text={citation} />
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
        data-dockable={Boolean(dockSettings) || undefined}
        data-dock-enabled={canPin || undefined}
        data-reader-mobile={mobile || undefined}
        style={
          {
            "--reader-dock-left": `${widths.left}px`,
            "--reader-dock-right": `${widths.right}px`,
            "--reader-divider-left": widths.left ? undefined : "0px",
            "--reader-divider-right": widths.right ? undefined : "0px",
            ...(dragWidth && { "--reader-drag-width": `${dragWidth.width}px` }),
          } as CSSProperties
        }
      >
        <div className="file-browser-reader-content" ref={readerContent}>{children}</div>
        {target && <DocumentDockDropPreview target={target} />}
        {placementMenu && (
          <NotesContextMenu label="移动面板" {...placementMenu} />
        )}
        {canPin && <DocumentDockEdgeTargets />}
        {sides.map((side) => {
          return (
            <Fragment key={side}>
              <aside
                className={`file-browser-reader-dock dock-${side}`}
                data-dock-side={side}
                aria-label={
                  sides.length === 1
                    ? "固定阅读面板"
                    : `固定阅读面板（${side === "left" ? "左侧" : "右侧"}）`
                }
                {...bindColumn}
              >
                <CustomDocumentDock
                  layout={layout}
                  groups={groups.filter((group) => sideOf(group) === side)}
                  changeDock={changeDock}
                  showPanel={showPanel}
                  startDrag={begin}
                  panels={dockPanels}
                  labels={labels}
                  hint={hint}
                  onReset={
                    customized && side === sides[0]
                      ? () => {
                          changeDock(() => reset);
                          if (isPinnedReaderPanel(groups[0].active))
                            focusToggle(groups[0].active);
                        }
                      : undefined
                  }
                />
              </aside>
              <DocumentDockWidthHandle
                side={side}
                className={`file-browser-reader-divider dock-${side}`}
                label={
                  sides.length === 1
                    ? "阅读侧栏宽度"
                    : `${side === "left" ? "左侧" : "右侧"}阅读侧栏宽度`
                }
                bounds={{
                  width: widths[side],
                  min: MIN_READER_PANEL_WIDTH,
                  max: maxWidth(side),
                }}
                onPreview={(width) =>
                  setDragWidth(
                    width === undefined ? undefined : { side, width },
                  )
                }
                onCommit={(width) => setWidth(side, width)}
              />
            </Fragment>
          );
        })}
        {dragWidth && sides.includes(dragWidth.side) && (
          <div
            className={`file-browser-reader-drag-guide dock-${dragWidth.side}`}
            aria-hidden="true"
          />
        )}
        <div className="file-browser-reader-panels" {...bindColumn}>
          {drawerOpen && <div className="file-browser-reader-drawer-backdrop" aria-hidden="true" onClick={close} />}
          {panels
            .filter(({ key }) => available(key) && !isPinned(key))
            .map((item) => renderPanel(item, false))}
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
