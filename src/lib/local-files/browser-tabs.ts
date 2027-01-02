import { fileSegments } from "./file-model";
import { browserLocation, updateBrowserLocation, emptyBrowserPane, emptyBrowserState, navigateBrowserPane, parseBrowserState, reconcileBrowserPaneMutation, type BrowserPaneState } from "./browser-state";
import type { BrowserMutation } from "./browser-operation-contract";

export interface BrowserWorkspaceTab extends BrowserPaneState { tabId: string; panel?: "library"; pinned?: boolean; anchor?: BrowserTabAnchor; restrictToAnchor?: boolean; returnToAnchor?: boolean }
export interface BrowserTabAnchor { rootId: string; node: string; label: string; missing?: boolean }
export type BrowserTabAction = "pin" | "others" | "right" | "restore" | "left" | "next" | "home" | "limit" | "auto-home";
export function browserTabAnchor(tab: BrowserWorkspaceTab): BrowserTabAnchor | undefined {
  const at = browserLocation(tab);
  return tab.anchor ?? (tab.pinned && at ? { rootId: at.rootId, node: at.node, label: at.node.split("/").pop() ?? "" } : undefined);
}
export function browserTabAllows(tab: BrowserWorkspaceTab, location: { rootId: string; node: string } | undefined) {
  if (tab.panel) return !location;
  const anchor = browserTabAnchor(tab);
  return !tab.pinned || !tab.restrictToAnchor || !anchor || anchor.missing || !location || (location.rootId === anchor.rootId && (!anchor.node || location.node === anchor.node || location.node.startsWith(anchor.node + "/")));
}
function parseAnchor(tab: BrowserWorkspaceTab, saved: BrowserWorkspaceTab): BrowserWorkspaceTab {
  if (!saved.pinned) return tab;
  let anchor: BrowserTabAnchor | undefined;
  try { const value = saved.anchor; if (value && typeof value.rootId === "string" && value.rootId.length > 0 && value.rootId.length <= 4096 && typeof value.node === "string" && typeof value.label === "string" && value.label.length <= 256) { fileSegments(value.node); anchor = { rootId: value.rootId, node: value.node, label: value.label, missing: value.missing === true }; } } catch { /* Fall back to the valid current location, not untrusted metadata. */ }
  return { ...tab, pinned: true, anchor: anchor ?? browserTabAnchor({ ...tab, pinned: true }), restrictToAnchor: saved.restrictToAnchor === true, returnToAnchor: saved.returnToAnchor === true };
}
export interface BrowserTabGroup { tabs: BrowserWorkspaceTab[]; active: number; closed?: BrowserWorkspaceTab[] }
const tabId = () => crypto.randomUUID();
export interface BrowserWorkspaceState { version: 2; groups: [BrowserTabGroup, BrowserTabGroup]; active: 0 | 1; ratio: number; extraGroups?: [BrowserTabGroup[], BrowserTabGroup[]]; activeRows?: [number, number]; visibleRows?: [number, number] }
export const MAX_BROWSER_TABS = 16;
export const activeBrowserPanes = (state: BrowserWorkspaceState): [BrowserPaneState, BrowserPaneState] => [state.groups[0].tabs[state.groups[0].active], state.groups[1].tabs[state.groups[1].active]];
const libraryTab = (id: string = tabId(), pinned = false): BrowserWorkspaceTab => ({ ...emptyBrowserPane(), tabId: id, panel: "library", pinned });
const restorable = (tab: BrowserWorkspaceTab) => Boolean(tab.panel || browserLocation(tab));
export function parseBrowserWorkspace(raw: string | null, allowLibrary = false): BrowserWorkspaceState {
  const old = parseBrowserState(raw);
  const fallback: BrowserWorkspaceState = { version: 2, groups: old.panes.map(pane => ({ tabs: [{ ...pane, tabId: tabId() }], active: 0 })) as BrowserWorkspaceState["groups"], active: old.active, ratio: old.ratio };
  try {
    if (!raw || raw.length > 512 * 1024) return fallback;
    const value = JSON.parse(raw);
    if (value.version !== 2 || !Array.isArray(value.groups) || value.groups.length !== 2) return fallback;
    const groups = value.groups.map((group: BrowserTabGroup) => {
      if (!group || !Array.isArray(group.tabs) || !group.tabs.length || group.tabs.length > MAX_BROWSER_TABS) throw new Error("无效标签页");
      // Reuse the established bounded path/history parser for each tab. No tab
      // can inject permissions or turn a saved path into an authorization.
      const seen = new Set<string>();
      const parseTab = (tab: BrowserWorkspaceTab, closed: boolean): BrowserWorkspaceTab => {
        const id = typeof tab.tabId === "string" && tab.tabId.length <= 80 && tab.tabId && !seen.has(tab.tabId) ? tab.tabId : tabId(); seen.add(id);
        // Non-filesystem tabs never inherit paths, selections or pin anchors,
        // even from a malformed saved workspace or its closed-tab stack.
        if (tab.panel) return allowLibrary && tab.panel === "library"
          ? libraryTab(id, !closed && tab.pinned === true) : { ...emptyBrowserPane(), tabId: id };
        const directory = { ...parseBrowserState(JSON.stringify({ panes: [tab] })).panes[0], tabId: id };
        return closed ? directory : parseAnchor(directory, tab);
      };
      const tabs = group.tabs.map(tab => parseTab(tab, false));
      const closed = (Array.isArray(group.closed) ? group.closed.slice(-16) : []).map(tab => parseTab(tab, true)).filter(restorable);
      return { tabs, closed, active: Number.isInteger(group.active) ? Math.max(0, Math.min(tabs.length - 1, group.active)) : 0 };
    }) as BrowserWorkspaceState["groups"];
    const extras = Array.isArray(value.extraGroups) && value.extraGroups.length === 2 ? value.extraGroups.map((items: BrowserTabGroup[]) => (Array.isArray(items) ? items.slice(0, 3) : []).map(group => parseBrowserWorkspace(JSON.stringify({ version: 2, groups: [group, group] }), allowLibrary).groups[0])) as [BrowserTabGroup[], BrowserTabGroup[]] : undefined;
    if (extras) for (const side of [0, 1] as const) {
      const seen = new Set(groups[side].tabs.map(tab => tab.tabId));
      extras[side] = extras[side].map(group => ({ ...group, tabs: group.tabs.map(tab => { const id = seen.has(tab.tabId) ? tabId() : tab.tabId; seen.add(id); return { ...tab, tabId: id }; }) }));
    }
    const visibleRows = extras ? extras.map((items, side) => Math.max(1, Math.min(items.length + 1, Number.isInteger(value.visibleRows?.[side]) ? value.visibleRows[side] : 1))) as [number, number] : undefined;
    const activeRows = extras ? extras.map((_, side) => Math.max(0, Math.min(visibleRows![side] - 1, Number.isInteger(value.activeRows?.[side]) ? value.activeRows[side] : 0))) as [number, number] : undefined;
    return { version: 2, groups, ...(extras ? { extraGroups: extras, activeRows, visibleRows } : {}), active: value.active === 1 ? 1 : 0, ratio: typeof value.ratio === "number" && Number.isFinite(value.ratio) ? Math.max(.25, Math.min(.75, value.ratio)) : .5 };
  } catch { return fallback; }
}
export function updateBrowserTab(state: BrowserWorkspaceState, side: 0 | 1, update: (pane: BrowserPaneState) => BrowserPaneState): BrowserWorkspaceState {
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  const group = groups[side];
  if (group.tabs[group.active].panel) return state;
  groups[side] = { ...group, tabs: group.tabs.map((tab, index) => index === group.active ? (() => { const next = update(tab); return browserTabAllows(tab, browserLocation(next)) ? { ...tab, ...next, tabId: tab.tabId, pinned: tab.pinned, anchor: tab.anchor, restrictToAnchor: tab.restrictToAnchor, returnToAnchor: tab.returnToAnchor } : tab; })() : tab) };
  return { ...state, groups };
}
export function openBrowserLibraryTab(state: BrowserWorkspaceState, side: 0 | 1): BrowserWorkspaceState {
  const group = state.groups[side];
  const existing = group.tabs.findIndex(tab => tab.panel === "library");
  if (existing >= 0) return selectBrowserTab(state, side, existing);
  if (group.tabs.length >= MAX_BROWSER_TABS) return state;
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  groups[side] = { ...group, tabs: [...group.tabs, libraryTab()], active: group.tabs.length };
  return { ...state, active: side, groups };
}
export function addBrowserTab(state: BrowserWorkspaceState, side: 0 | 1, fallbackRootId?: string): BrowserWorkspaceState {
  const group = state.groups[side];
  if (group.tabs.length >= MAX_BROWSER_TABS) return state;
  const current = group.tabs[group.active], location = browserLocation(current);
  let tab = emptyBrowserState().panes[0];
  if (location) tab = { ...navigateBrowserPane(tab, location.rootId, location.node), sort: current.sort, showHidden: current.showHidden };
  else if (current.panel && fallbackRootId) tab = navigateBrowserPane(tab, fallbackRootId, "");
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  groups[side] = { ...group, tabs: [...group.tabs, { ...tab, tabId: tabId() }], active: group.tabs.length };
  return { ...state, active: side, groups };
}
export function selectBrowserTab(state: BrowserWorkspaceState, side: 0 | 1, index: number, close = false, confirmedPinned = false): BrowserWorkspaceState {
  const group = state.groups[side];
  if (!Number.isInteger(index) || !group.tabs[index] || (close && !confirmedPinned && (group.tabs.length === 1 || group.tabs[index].pinned))) return state;
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  const remaining = close ? group.tabs.filter((_, at) => at !== index) : group.tabs;
  let tabs = remaining.length ? remaining : [{ ...emptyBrowserState().panes[0], tabId: tabId() }];
  const active = close ? Math.min(tabs.length - 1, group.active - (index < group.active ? 1 : 0)) : index;
  if (!close && index !== group.active) {
    const target = tabs[index], anchor = browserTabAnchor(target);
    if (target.pinned && target.returnToAnchor && anchor && !anchor.missing) tabs = tabs.map((tab, at) => at === index ? { ...tab, ...navigateBrowserPane(tab, anchor.rootId, anchor.node) } : tab);
  }
  groups[side] = { ...group, tabs, active, ...(close ? { closed: [...(group.closed ?? []), group.tabs[index]].slice(-16) } : {}) };
  return { ...state, active: side, groups };
}
export function reconcileBrowserTabs(state: BrowserWorkspaceState, change: BrowserMutation): BrowserWorkspaceState {
  if (change.kind === "refresh") return state;
  const reconcile = (tab: BrowserWorkspaceTab): BrowserWorkspaceTab => {
    if (tab.panel) return tab;
    const anchor = browserTabAnchor(tab);
    const mapped = anchor && !anchor.missing ? reconcileBrowserPaneMutation({ ...emptyBrowserState().panes[0], history: [{ ...anchor, selected: [], scrollTop: 0 }], index: 0 }, change).history[0] : null;
    return { ...tab, ...reconcileBrowserPaneMutation(tab, change), ...(anchor ? { anchor: mapped ? { ...anchor, rootId: mapped.rootId, node: mapped.node } : { ...anchor, missing: true } } : {}) };
  };
  const apply = (group: BrowserTabGroup) => ({ ...group, tabs: group.tabs.map(reconcile), closed: group.closed?.map(reconcile).filter(restorable) });
  return { ...state, groups: state.groups.map(apply) as BrowserWorkspaceState["groups"], ...(state.extraGroups ? { extraGroups: state.extraGroups.map(groups => groups.map(apply)) as [BrowserTabGroup[], BrowserTabGroup[]] } : {}) };
}

/** All advanced tab actions address stable IDs, never a stale context-menu index. */
export function modifyBrowserTabs(state: BrowserWorkspaceState, side: 0 | 1, id: string, action: BrowserTabAction, confirmedPinned = false): BrowserWorkspaceState {
  const group = state.groups[side], index = group.tabs.findIndex(tab => tab.tabId === id);
  if (index < 0) return state;
  let tabs = [...group.tabs], closed = [...(group.closed ?? [])];
  const activeId = tabs[group.active].tabId;
  if (action === "pin") tabs[index] = { ...tabs[index], pinned: !tabs[index].pinned, anchor: tabs[index].pinned ? undefined : browserTabAnchor({ ...tabs[index], pinned: true }), restrictToAnchor: false, returnToAnchor: false };
  else if (action === "home" || action === "limit" || action === "auto-home") {
    const tab = tabs[index], anchor = browserTabAnchor(tab);
    if (!tab.pinned || !anchor || anchor.missing) return state;
    if (action === "home") tabs[index] = { ...tab, ...navigateBrowserPane(tab, anchor.rootId, anchor.node) };
    if (action === "limit") tabs[index] = { ...tab, ...(tab.restrictToAnchor ? {} : navigateBrowserPane(tab, anchor.rootId, anchor.node)), restrictToAnchor: !tab.restrictToAnchor };
    if (action === "auto-home") tabs[index] = { ...tab, returnToAnchor: !tab.returnToAnchor };
  }
  else if (action === "restore") {
    if (!closed.length || tabs.length >= MAX_BROWSER_TABS) return state;
    tabs.push({ ...closed.pop()!, tabId: tabId(), pinned: false, anchor: undefined, restrictToAnchor: false, returnToAnchor: false });
  } else if (action === "left" || action === "next") return reorderBrowserTab(state, side, id, tabs[index + (action === "left" ? -1 : 1)]?.tabId);
  else {
    const removed = tabs.filter((tab, at) => (confirmedPinned || !tab.pinned) && at !== index && (action === "others" || at > index));
    closed = [...closed, ...removed].slice(-16);
    tabs = tabs.filter(tab => !removed.includes(tab));
  }
  const active = action === "home" ? index : action === "restore" ? tabs.length - 1 : Math.max(0, tabs.findIndex(tab => tab.tabId === activeId));
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  groups[side] = { tabs, closed, active: tabs.some(tab => tab.tabId === activeId) || action === "restore" ? active : tabs.findIndex(tab => tab.tabId === id) };
  return { ...state, groups, active: side };
}
export function reorderBrowserTab(state: BrowserWorkspaceState, side: 0 | 1, id: string, targetId?: string): BrowserWorkspaceState {
  const group = state.groups[side], from = group.tabs.findIndex(tab => tab.tabId === id), to = group.tabs.findIndex(tab => tab.tabId === targetId);
  if (from < 0 || to < 0 || from === to) return state;
  const tabs = [...group.tabs], activeId = tabs[group.active].tabId;
  tabs.splice(to, 0, ...tabs.splice(from, 1));
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  groups[side] = { ...group, tabs, active: tabs.findIndex(tab => tab.tabId === activeId) };
  return { ...state, groups };
}

export function transferBrowserTab(state: BrowserWorkspaceState, side: 0 | 1, row: number, id: string, copy: boolean): BrowserWorkspaceState {
  const targetSide = side === 0 ? 1 : 0;
  const target = state.groups[targetSide];
  const sourceRow = state.activeRows?.[side] ?? 0;
  const rows = browserSideRows(state, side);
  const source = rows[row];
  const index = source?.tabs.findIndex(tab => tab.tabId === id) ?? -1;
  if (!source || index < 0 || target.tabs.length >= MAX_BROWSER_TABS) return state;

  const tab = source.tabs[index];
  // Older sessions only enforce unique IDs within each side.
  const needsNewId = copy || browserSideRows(state, targetSide).some(group => group.tabs.some(tab => tab.tabId === id));
  const groups = [...state.groups] as BrowserWorkspaceState["groups"];
  groups[targetSide] = { ...target, tabs: [...target.tabs, needsNewId ? { ...tab, tabId: tabId() } : tab], active: target.tabs.length };
  if (copy) return { ...state, groups, active: targetSide };

  const tabs = source.tabs.filter((_, at) => at !== index);
  if (!tabs.length) tabs.push({ ...emptyBrowserState().panes[0], tabId: tabId() });
  const remaining = { ...source, tabs, active: Math.min(tabs.length - 1, source.active - Number(index < source.active)) };
  if (row === sourceRow) {
    groups[side] = remaining;
    return { ...state, groups, active: targetSide };
  }
  const extraGroups = [...state.extraGroups!] as NonNullable<BrowserWorkspaceState["extraGroups"]>;
  rows[row] = remaining;
  extraGroups[side] = rows.filter((_, at) => at !== sourceRow);
  return { ...state, groups, extraGroups, active: targetSide };
}

/** Move entire groups, retaining every tab's identity and state. */
export function exchangeBrowserPanes(state: BrowserWorkspaceState): BrowserWorkspaceState {
  return { ...state, ...(state.extraGroups ? { extraGroups: [state.extraGroups[1], state.extraGroups[0]] as [BrowserTabGroup[], BrowserTabGroup[]], activeRows: [state.activeRows?.[1] ?? 0, state.activeRows?.[0] ?? 0] as [number, number], visibleRows: [state.visibleRows?.[1] ?? 1, state.visibleRows?.[0] ?? 1] as [number, number] } : {}), groups: [state.groups[1], state.groups[0]], active: state.active === 0 ? 1 : 0 };
}
/** Only navigate the opposite active tab; its other tabs remain untouched. */
export function mirrorBrowserPath(state: BrowserWorkspaceState): BrowserWorkspaceState {
  const source = browserLocation(activeBrowserPanes(state)[state.active]);
  if (!source) return state;
  return updateBrowserTab(state, state.active === 0 ? 1 : 0, pane => navigateBrowserPane(pane, source.rootId, source.node));
}


/** groups always contains each side's active row, so the existing operation,
 * preview and tab reducers keep one authoritative source/target pair. */
export function browserSideRows(state: BrowserWorkspaceState, side: 0 | 1) {
  const rows = [...(state.extraGroups?.[side] ?? [])];
  rows.splice(state.activeRows?.[side] ?? 0, 0, state.groups[side]);
  return rows;
}
export function activateBrowserRow(state: BrowserWorkspaceState, side: 0 | 1, row: number): BrowserWorkspaceState {
  if (!state.extraGroups && row === 0) return { ...state, active: side };
  const rows = browserSideRows(state, side);
  if (!rows[row]) return state;
  const groups = [...state.groups] as BrowserWorkspaceState["groups"], extraGroups = [...(state.extraGroups ?? [[], []])] as [BrowserTabGroup[], BrowserTabGroup[]], activeRows = [...(state.activeRows ?? [0, 0])] as [number, number];
  groups[side] = rows[row]; extraGroups[side] = rows.filter((_, at) => at !== row); activeRows[side] = row;
  return { ...state, groups, extraGroups, activeRows, active: side };
}
export function updateBrowserRow(state: BrowserWorkspaceState, side: 0 | 1, row: number, update: (pane: BrowserPaneState) => BrowserPaneState): BrowserWorkspaceState {
  if (!browserSideRows(state, side)[row]) return state;
  if (row === (state.activeRows?.[side] ?? 0)) return updateBrowserTab(state, side, update);
  const changed = updateBrowserTab(activateBrowserRow(state, side, row), side, update);
  return { ...activateBrowserRow(changed, side, state.activeRows?.[side] ?? 0), active: state.active };
}
export function setBrowserRowCount(state: BrowserWorkspaceState, side: 0 | 1, count: number): BrowserWorkspaceState {
  if (!Number.isInteger(count) || count < 1 || count > 4) return state;
  let next = state;
  const rows = browserSideRows(next, side);
  while (rows.length < count) {
    const current = rows[rows.length - 1].tabs[rows[rows.length - 1].active];
    rows.push({ tabs: [{ ...current, history: current.history.map(entry => ({ ...entry, selected: [], scrollTop: 0 })), tabId: tabId(), pinned: false, anchor: undefined, restrictToAnchor: false, returnToAnchor: false }], active: 0 });
  }
  const activeRow = Math.min(state.activeRows?.[side] ?? 0, count - 1);
  const groups = [...next.groups] as BrowserWorkspaceState["groups"], extraGroups = [...(next.extraGroups ?? [[], []])] as [BrowserTabGroup[], BrowserTabGroup[]], activeRows = [...(next.activeRows ?? [0, 0])] as [number, number], visibleRows = [...(next.visibleRows ?? [1, 1])] as [number, number];
  groups[side] = rows[activeRow]; extraGroups[side] = rows.filter((_, at) => at !== activeRow); activeRows[side] = activeRow; visibleRows[side] = count;
  next = { ...next, groups, extraGroups, activeRows, visibleRows };
  return next;
}

/** Root identity, not path prefixes: independent parent/child grants remain usable. */
export function revokeBrowserRoot(state: BrowserWorkspaceState, rootId: string, fallbackRootId?: string): BrowserWorkspaceState {
  const clean = (tab: BrowserWorkspaceTab): BrowserWorkspaceTab => {
    if (tab.panel) return tab;
    const history = tab.history.filter(entry => entry.rootId !== rootId);
    const before = tab.history.slice(0, tab.index).filter(entry => entry.rootId === rootId).length;
    const next = { ...tab, ...(tab.anchor?.rootId === rootId ? { anchor: { ...tab.anchor, missing: true } } : {}), history, index: Math.min(tab.index - before, history.length - 1) };
    return history.length || !fallbackRootId ? next : { ...navigateBrowserPane(next, fallbackRootId, ""), tabId: tab.tabId, pinned: tab.pinned };
  };
  const apply = (group: BrowserTabGroup) => ({ ...group, tabs: group.tabs.map(clean), closed: group.closed?.filter(tab => tab.panel || tab.history.some(entry => entry.rootId !== rootId)).map(clean) });
  return { ...state, groups: state.groups.map(apply) as BrowserWorkspaceState["groups"], ...(state.extraGroups ? { extraGroups: state.extraGroups.map(groups => groups.map(apply)) as [BrowserTabGroup[], BrowserTabGroup[]] } : {}) };
}

/** Session-only grants end with the page. Each row restarts with one blank
 * tab that keeps the active tab's display choices; layout is preserved. */
export function resetSessionBrowserTabs(state: BrowserWorkspaceState): BrowserWorkspaceState {
  const reset = ({ tabs, active }: BrowserTabGroup): BrowserTabGroup => {
    const { tabId, sort, showHidden, view } = tabs[active];
    return { tabs: [{ tabId, sort, showHidden, ...(view ? { view } : {}), history: [], index: -1 }], closed: [], active: 0 };
  };
  return { ...state, groups: state.groups.map(reset) as BrowserWorkspaceState["groups"], ...(state.extraGroups ? { extraGroups: state.extraGroups.map(groups => groups.map(reset)) as [BrowserTabGroup[], BrowserTabGroup[]] } : {}) };
}

/** An explicit reveal reuses an existing directory; it is not a request to
 * duplicate the current tab. New tabs remain available through the + control. */
export function revealBrowserFile(state: BrowserWorkspaceState, rootId: string, file: string, preserveHidden = false): BrowserWorkspaceState {
  const node = fileSegments(file).slice(0, -1).join("/");
  const matches = (tab: BrowserWorkspaceTab) => { const at = browserLocation(tab); return at?.rootId === rootId && at.node === node; };
  const selectFile = (pane: BrowserPaneState) => ({
    ...updateBrowserLocation(navigateBrowserPane(pane, rootId, node), { selected: [file], scrollTop: 0 }),
    showHidden: preserveHidden ? pane.showHidden : true,
  });
  const other = state.active === 0 ? 1 : 0;
  for (const side of [state.active, other] as const) {
    const rows = browserSideRows(state, side).slice(0, state.visibleRows?.[side] ?? 1);
    const activeRow = state.activeRows?.[side] ?? 0;
    for (const row of [activeRow, ...rows.map((_, index) => index).filter(index => index !== activeRow)]) {
      const group = rows[row];
      if (!group) continue;
      const index = matches(group.tabs[group.active]) ? group.active : group.tabs.findIndex(matches);
      if (index < 0) continue;
      const next = selectBrowserTab(activateBrowserRow(state, side, row), side, index);
      return updateBrowserTab(next, side, selectFile);
    }
  }
  const next = addBrowserTab(state, state.active);
  return next === state ? state : updateBrowserTab(next, state.active, selectFile);
}
