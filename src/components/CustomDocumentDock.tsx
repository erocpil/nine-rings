import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  moveDockPanel,
  type DocumentDockLayout,
  type DockPanel,
  type visibleDockGroups,
} from "../lib/document-dock-layout";

interface Props {
  layout: DocumentDockLayout;
  groups: ReturnType<typeof visibleDockGroups>;
  changeDock(change: (layout: DocumentDockLayout | undefined) => DocumentDockLayout | undefined): boolean;
  showPanel(panel: DockPanel): boolean;
  startDrag(panel: DockPanel, event: PointerEvent): void;
  onReset?(): void;
  panels: Partial<Record<DockPanel, ReactNode>>;
  labels: Partial<Record<DockPanel, string>>;
  hint(panel: DockPanel): string | undefined;
}

export function CustomDocumentDock({
  changeDock,
  showPanel,
  startDrag,
  layout,
  groups,
  onReset,
  panels,
  labels,
  hint,
}: Props) {
  const visibleWeight = groups.reduce(
    (total, group) => total + group.weight,
    0,
  );
  const prefix = useId();
  const [resize, setResize] = useState<{
    index: number;
    weight: number;
    next: number;
    nextWeight: number;
  }>();
  const pointer = useRef<{
    id: number;
    top: number;
    height: number;
    total: number;
    start: number;
  }>();
  useEffect(() => {
    pointer.current = undefined;
    setResize(undefined);
  }, [layout]);
  const keepSizes = (value: NonNullable<typeof resize>) =>
    changeDock((current) =>
      current === undefined
        ? current
        : {
            ...current,
            groups: current.groups.map((group, index) =>
              index === value.index
                ? { ...group, weight: value.weight }
                : index === value.next
                  ? { ...group, weight: value.nextWeight }
                  : group,
            ),
          },
    );
  const sizes = (index: number, next: number, total: number, ratio: number) => {
    const weight = total * Math.max(0.15, Math.min(0.85, ratio));
    return { index, next, weight, nextWeight: total - weight };
  };
  return (
    <div className="document-dock-custom">
      {groups.map((group, index) => {
        const next = groups[index + 1];
        const weight =
          resize?.index === group.index
            ? resize.weight
            : resize?.next === group.index
              ? resize.nextWeight
              : group.weight;
        const total = next ? group.weight + next.weight : 1;
        const ratio = group.weight / total;
        return (
          <Fragment key={[...layout.groups[group.index].panels].sort().join(",")}>
            <section
              className="document-dock-group"
              data-dock-target={group.active}
              data-dock-peer={group.panels.find(
                (panel) => panel !== group.active,
              )}
              data-dock-drop={hint(group.active)}
              style={{ flexGrow: weight / visibleWeight }}
            >
              {group.panels.length > 1 && (
                <div
                  className="document-dock-tabs"
                  role="tablist"
                  aria-label="导航面板标签"
                >
                  {group.panels.map((panel, tabIndex) => (
                    <button
                      type="button"
                      key={panel}
                      id={prefix + "-tab-" + panel}
                      role="tab"
                      data-dock-panel={panel}
                      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+Enter Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
                      aria-selected={group.active === panel}
                      aria-controls={prefix + "-panel-" + panel}
                      tabIndex={group.active === panel ? 0 : -1}
                      title={labels[panel]}
                      onPointerDown={(event) =>
                        startDrag(panel, event.nativeEvent)
                      }
                      onClick={() => showPanel(panel)}
                      onKeyDown={(event) => {
                        if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
                          event.preventDefault();
                          event.stopPropagation();
                          const after = event.key === "ArrowRight";
                          const neighbor = group.panels[tabIndex + (after ? 1 : -1)];
                          if (neighbor) changeDock(current => current && moveDockPanel(current, panel, neighbor, "tab", after ? "after" : "before"));
                          return;
                        }
                        const last = group.panels.length - 1;
                        const target =
                          event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? last
                              : event.key === "ArrowLeft"
                                ? (tabIndex + last) % group.panels.length
                                : event.key === "ArrowRight"
                                  ? (tabIndex + 1) % group.panels.length
                                  : -1;
                        if (target < 0) return;
                        event.preventDefault();
                        event.stopPropagation();
                        const nextPanel = group.panels[target];
                        if (showPanel(nextPanel))
                          document
                            .getElementById(prefix + "-tab-" + nextPanel)
                            ?.focus();
                      }}
                    >
                      {labels[panel]}
                    </button>
                  ))}
                </div>
              )}
              {group.panels.map((panel) => (
                <div
                  key={panel}
                  className="document-panel-slot document-dock-content"
                  data-panel={panel}
                  id={prefix + "-panel-" + panel}
                  role={group.panels.length > 1 ? "tabpanel" : undefined}
                  aria-labelledby={
                    group.panels.length > 1
                      ? prefix + "-tab-" + panel
                      : undefined
                  }
                  hidden={group.active !== panel}
                >
                  {panels[panel]}
                </div>
              ))}
            </section>
            {next && (
              <div
                className="document-panel-divider document-dock-splitter"
                role="separator"
                tabIndex={0}
                aria-label="调整固定面板高度"
                aria-orientation="horizontal"
                aria-valuemin={15}
                aria-valuemax={85}
                aria-valuenow={Math.round(
                  100 *
                    (resize?.index === group.index
                      ? resize.weight / total
                      : ratio),
                )}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  const splitter = event.currentTarget;
                  const above =
                      splitter.previousElementSibling?.getBoundingClientRect(),
                    below =
                      splitter.nextElementSibling?.getBoundingClientRect();
                  if (!above || !below) return;
                  pointer.current = {
                    id: event.pointerId,
                    top: above.top + event.clientY - above.bottom,
                    height: above.height + below.height,
                    total,
                    start: event.clientY,
                  };
                  splitter.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => {
                  const drag = pointer.current;
                  if (drag?.id !== event.pointerId) return;
                  setResize(
                    sizes(
                      group.index,
                      next.index,
                      drag.total,
                      (event.clientY - drag.top) / Math.max(1, drag.height),
                    ),
                  );
                }}
                onPointerUp={(event) => {
                  const drag = pointer.current;
                  if (drag?.id !== event.pointerId) return;
                  pointer.current = undefined;
                  if (event.clientY !== drag.start) {
                    keepSizes(
                      sizes(
                        group.index,
                        next.index,
                        drag.total,
                        (event.clientY - drag.top) / Math.max(1, drag.height),
                      ),
                    );
                  }
                  setResize(undefined);
                }}
                onLostPointerCapture={() => {
                  pointer.current = undefined;
                  setResize(undefined);
                }}
                onKeyDown={(event) => {
                  const target =
                    event.key === "Home"
                      ? 0.15
                      : event.key === "End"
                        ? 0.85
                        : event.key === "ArrowUp"
                          ? ratio - 0.05
                          : event.key === "ArrowDown"
                            ? ratio + 0.05
                            : undefined;
                  if (target === undefined) return;
                  event.preventDefault();
                  keepSizes(sizes(group.index, next.index, total, target));
                }}
              />
            )}
          </Fragment>
        );
      })}
      {onReset && <button
        className="document-dock-reset"
        type="button"
        onClick={onReset}
      >
        恢复默认面板布局
      </button>}
    </div>
  );
}
