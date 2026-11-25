export type DockPanel = "outline" | "bookmark" | "matches" | "files";
export type DockDrop = "before" | "tab" | "after";
export type DockTabPosition = "before" | "after";
export type DockSide = "left" | "right";
export const dockSides: readonly DockSide[] = ["left", "right"];

export interface DockGroup {
  panels: DockPanel[];
  active: DockPanel;
  weight: number;
  side?: DockSide;
}

export interface DocumentDockLayout {
  groups: DockGroup[];
  closed: DockPanel[];
  widths?: Partial<Record<DockSide, number>>;
}

export function isDockSide(value: unknown): value is DockSide {
  return value === "left" || value === "right";
}

export function isDockPanel(value: unknown): value is DockPanel {
  return value === "outline" || value === "bookmark" || value === "matches" || value === "files";
}

export function normalizeDocumentDock(
  value: unknown,
  { accepts, allowEmpty = false }: {
    accepts?: (panel: DockPanel) => boolean;
    allowEmpty?: boolean;
  } = {},
): DocumentDockLayout | undefined {
  const raw = value as Partial<DocumentDockLayout> | undefined;
  if (!Array.isArray(raw?.groups)) return;
  const seen = new Set<DockPanel>();
  const groups: DockGroup[] = [];
  for (const item of raw.groups) {
    if (!Array.isArray(item?.panels)) continue;
    const panels = item.panels.filter((panel) => {
      if (!isDockPanel(panel) || seen.has(panel) || accepts?.(panel) === false) return false;
      seen.add(panel);
      return true;
    });
    if (!panels.length) continue;
    groups.push({
      panels,
      active: panels.includes(item.active) ? item.active : panels[0],
      weight:
        typeof item.weight === "number" && Number.isFinite(item.weight)
          ? Math.max(0.01, Math.min(12, item.weight))
          : 1,
      ...(isDockSide(item.side) ? { side: item.side } : {}),
    });
  }
  if (!groups.length && !allowEmpty) return;
  const widths: Partial<Record<DockSide, number>> = {};
  for (const side of dockSides) {
    const width = raw.widths?.[side];
    if (typeof width === "number" && Number.isFinite(width)) widths[side] = Math.max(180, Math.min(600, width));
  }
  return {
    groups,
    ...(Object.keys(widths).length ? { widths } : {}),
    closed: Array.isArray(raw.closed)
      ? [...new Set(raw.closed.filter((panel) => seen.has(panel)))]
      : [],
  };
}

export function visibleDockGroups(
  layout: DocumentDockLayout,
  available: (panel: DockPanel) => boolean,
) {
  return layout.groups.flatMap((group, index) => {
    const panels = group.panels.filter(
      (panel) => available(panel) && !layout.closed.includes(panel),
    );
    return panels.length
      ? [
          {
            ...group,
            index,
            panels,
            active: panels.includes(group.active) ? group.active : panels[0],
          },
        ]
      : [];
  });
}

export function openDockPanel(
  layout: DocumentDockLayout,
  panel: DockPanel,
  close = false,
): DocumentDockLayout {
  const group = layout.groups.find((item) => item.panels.includes(panel));
  if (close)
    return { ...layout, closed: [...new Set([...layout.closed, panel])] };
  const groups = group
    ? layout.groups.map((item) =>
        item === group ? { ...item, active: panel } : item,
      )
    : [...layout.groups, { panels: [panel], active: panel, weight: 1 }];
  return { ...layout, groups, closed: layout.closed.filter((item) => item !== panel) };
}

export function removeDockPanel(layout: DocumentDockLayout, panel: DockPanel): DocumentDockLayout {
  return {
    ...layout,
    groups: layout.groups.flatMap(group => {
      if (!group.panels.includes(panel)) return [group];
      const panels = group.panels.filter(item => item !== panel);
      return panels.length ? [{ ...group, panels, active: panels.includes(group.active) ? group.active : panels[0] }] : [];
    }),
    closed: layout.closed.filter(item => item !== panel),
  };
}

export function dockPanelAtSide(layout: DocumentDockLayout, panel: DockPanel, side: DockSide, defaultSide: DockSide): DocumentDockLayout {
  const source = layout.groups.find(group => group.panels.includes(panel));
  if (source?.panels.length === 1 && (source.side ?? defaultSide) === side && !layout.closed.includes(panel)) return layout;
  const groups = layout.groups.flatMap(group => {
    if (group !== source) return [group];
    const panels = group.panels.filter(item => item !== panel);
    return panels.length ? [{ ...group, panels, active: panels.includes(group.active) ? group.active : panels[0] }] : [];
  });
  groups.push({ panels: [panel], active: panel, side, weight: source?.panels.length === 1 ? source.weight : 1 });
  return { ...layout, groups, closed: layout.closed.filter(item => item !== panel) };
}

export function moveDockPanel(
  layout: DocumentDockLayout,
  panel: DockPanel,
  target: DockPanel,
  drop: DockDrop,
  tabPosition?: DockTabPosition,
): DocumentDockLayout {
  const destination = layout.groups.find((group) =>
    group.panels.includes(target),
  );
  if (
    !destination ||
    panel === target ||
    (drop === "tab" && !tabPosition && destination.panels.includes(panel))
  )
    return layout;
  const removed = layout.groups.find((group) => group.panels.includes(panel));
  const groups = layout.groups.flatMap((group) => {
    const panels = group.panels.filter((item) => item !== panel);
    if (!panels.length) return [];
    const next = {
      ...group,
      panels,
      active: panels.includes(group.active) ? group.active : panels[0],
    };
    if (group !== destination) return [next];
    if (drop === "tab") {
      const index = tabPosition ? panels.indexOf(target) + Number(tabPosition === "after") : panels.length;
      const ordered = [...panels.slice(0, index), panel, ...panels.slice(index)];
      return [{ ...next, panels: ordered, active: panel }];
    }
    const weight =
      removed?.panels.length === 1 ? removed.weight : next.weight / 2;
    if (removed?.panels.length !== 1) next.weight = weight;
    const added = { ...next, panels: [panel], active: panel, weight };
    return drop === "before" ? [added, next] : [next, added];
  });
  if (drop === "tab" && removed === destination && !layout.closed.includes(panel)
    && groups[layout.groups.indexOf(destination)].panels.every((item, index) => destination.panels[index] === item)) return layout;
  return { ...layout, groups, closed: layout.closed.filter((item) => item !== panel) };
}
