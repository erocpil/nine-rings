import { expect, it, vi } from "vitest";
import {
  activateBrowserRow,
  addBrowserTab,
  browserSideRows,
  browserTabAllows,
  browserTabAnchor,
  MAX_BROWSER_TABS,
  mirrorBrowserPath,
  modifyBrowserTabs,
  openBrowserLibraryTab,
  parseBrowserWorkspace,
  reconcileBrowserTabs,
  revokeBrowserRoot,
  selectBrowserTab,
  setBrowserRowCount,
  transferBrowserTab,
  updateBrowserTab,
} from "../../src/lib/local-files/browser-tabs";
import {
  browserLocation,
  navigateBrowserPane,
} from "../../src/lib/local-files/browser-state";
import {
  readNamedBrowserWorkspaces,
  saveNamedBrowserWorkspaces,
} from "../../src/lib/local-files/browser-named-workspaces";
import {
  libraryRows,
  libraryTreeAction,
} from "../../src/apps/cross/library/tree";

function directories() {
  let state = parseBrowserWorkspace(null);
  state = updateBrowserTab(state, 0, (pane) =>
    navigateBrowserPane(navigateBrowserPane(pane, "A", ""), "A", "notes"),
  );
  return updateBrowserTab(state, 1, (pane) =>
    navigateBrowserPane(pane, "B", "backup"),
  );
}

it("opens one library beside existing tabs and excludes it from file navigation, history and pin anchors", () => {
  const original = directories();
  let state = openBrowserLibraryTab(original, 0);
  const library = state.groups[0].tabs[1];
  expect(library.panel).toBe("library");
  expect(browserLocation(library)).toBeUndefined();
  expect(state.groups[0].tabs[0]).toBe(original.groups[0].tabs[0]);
  expect(state.groups[1]).toBe(original.groups[1]);
  state = modifyBrowserTabs(state, 0, library.tabId, "pin");
  expect(browserTabAnchor(state.groups[0].tabs[1])).toBeUndefined();
  expect(
    browserTabAllows(state.groups[0].tabs[1], { rootId: "A", node: "notes" }),
  ).toBe(false);
  for (const action of ["limit", "home", "auto-home"] as const)
    expect(modifyBrowserTabs(state, 0, library.tabId, action)).toBe(state);
  const update = vi.fn();
  expect(updateBrowserTab(state, 0, update)).toBe(state);
  expect(update).not.toHaveBeenCalled();
  const opposite = { ...state, active: 1 as const };
  expect(mirrorBrowserPath(opposite)).toBe(opposite);
  const disk = selectBrowserTab(state, 0, 0);
  expect(browserLocation(disk.groups[0].tabs[0])?.node).toBe("notes");
  expect(openBrowserLibraryTab(disk, 0)).toEqual(state);
  const added = addBrowserTab(state, 0, "A");
  expect(browserLocation(added.groups[0].tabs[2])?.rootId).toBe("A");
  expect(added.groups[0].tabs[2].panel).toBeUndefined();
  let full = original;
  for (let i = 1; i < MAX_BROWSER_TABS; i++) full = addBrowserTab(full, 0);
  expect(openBrowserLibraryTab(full, 0)).toBe(full);
});
it("uses the same rules for saved layouts, extra rows, cross-pane moves and closed library tabs", () => {
  let state = openBrowserLibraryTab(
    activateBrowserRow(setBrowserRowCount(directories(), 0, 2), 0, 1),
    0,
  );
  const id = state.groups[0].tabs[1].tabId;
  state = modifyBrowserTabs(state, 0, id, "pin");
  state = activateBrowserRow(state, 0, 0);
  let saved = "";
  const store = {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
  };
  saveNamedBrowserWorkspaces(store, [
    { id: "1", name: "Layout", layout: state },
  ]);
  const restored = readNamedBrowserWorkspaces(store, true)[0].layout;
  expect(browserSideRows(restored, 0)[1].tabs[1]).toMatchObject({
    panel: "library",
    pinned: true,
    history: [],
  });
  expect(
    browserSideRows(readNamedBrowserWorkspaces(store)[0].layout, 0)[1].tabs[1]
      .panel,
  ).toBeUndefined();
  state = transferBrowserTab(restored, 0, 1, id, false);
  expect(state.groups[1].tabs[1]).toMatchObject({
    panel: "library",
    pinned: true,
  });
  state = selectBrowserTab(state, 1, 1, true, true);
  state = reconcileBrowserTabs(state, {
    kind: "trash",
    rootId: "B",
    node: "backup/file",
  });
  state = revokeBrowserRoot(state, "A", "B");
  state = parseBrowserWorkspace(JSON.stringify(state), true);
  state = modifyBrowserTabs(state, 1, state.groups[1].tabs[0].tabId, "restore");
  expect(state.groups[1].tabs[1]).toMatchObject({
    panel: "library",
    pinned: false,
    history: [],
    index: -1,
  });
  const clean = revokeBrowserRoot(state, "B", "other");
  expect(browserLocation(clean.groups[1].tabs[1])).toBeUndefined();
});
it("never revives a saved path from a library tab, even without a library capability", () => {
  const state = directories();
  const tab = state.groups[0].tabs[0];
  Object.assign(tab, {
    panel: "library",
    pinned: true,
    anchor: { rootId: "A", node: "secret", label: "hidden" },
    returnToAnchor: true,
  });
  state.groups[0].closed = [tab];
  for (const allowed of [false, true]) {
    const group = parseBrowserWorkspace(JSON.stringify(state), allowed)
      .groups[0];
    expect(group.tabs[0].panel).toBe(allowed ? "library" : undefined);
    expect(group.tabs[0].history).toEqual([]);
    expect(group.tabs[0].anchor).toBeUndefined();
    expect(group.closed?.length).toBe(allowed ? 1 : 0);
    if (allowed) expect(group.closed?.[0].history).toEqual([]);
  }
});
it("keeps source order, includes search ancestors and preserves collapsed branches", () => {
  const items = ["parent", "other", "child", "sibling", "grandchild"].map(
    (id, index) => ({
      id,
      title: "same",
      parentId: [null, null, "parent", "parent", "child"][index],
    }),
  );
  const folded = new Set(["child"]);
  const rows = libraryRows(items, folded);
  expect(rows.map((row) => row.item.id)).toEqual([
    "parent",
    "child",
    "sibling",
    "other",
  ]);
  expect(rows.map((row) => row.expanded)).toEqual([
    true,
    false,
    undefined,
    undefined,
  ]);
  const matches = libraryRows(
    items,
    new Set(),
    new Set(["grandchild", "missing"]),
  );
  expect(matches.map((row) => [row.item.id, row.context, row.depth])).toEqual([
    ["parent", true, 0],
    ["child", true, 1],
    ["grandchild", false, 2],
  ]);
  expect(libraryRows(items, folded, new Set())).toEqual([]);
  const jump = (index: number, key: string) =>
    libraryTreeAction(rows, index, key, 2);
  expect(jump(0, "ArrowRight")).toBe(items[2]);
  expect(jump(1, "ArrowRight")).toBe("toggle");
  expect(jump(3, "ArrowRight")).toBe(items[1]);
  expect(jump(1, "ArrowLeft")).toBe(items[0]);
  expect(jump(0, "ArrowLeft")).toBe("toggle");
  expect(jump(3, "ArrowLeft")).toBe(items[1]);
  expect(jump(0, "PageDown")).toBe(items[3]);
  expect(jump(1, "PageUp")).toBe(items[0]);
  expect(jump(2, "Home")).toBe(items[0]);
  expect(jump(1, "End")).toBe(items[1]);
  expect(jump(0, "ArrowUp")).toBe(items[0]);
  expect(jump(3, "ArrowDown")).toBe(items[1]);
  expect(jump(0, "Enter")).toBe("open");
  expect(jump(-1, "Enter")).toBeUndefined();
  expect(jump(0, "Delete")).toBeUndefined();
});
it("walks deep trees iteratively and terminates with corrupt links", () => {
  const items = Array.from({ length: 12000 }, (_, i) => ({
    id: String(i),
    parentId: i ? String(i - 1) : null,
    title: "x",
  }));
  const rows = libraryRows(items, new Set(), new Set(["11999"]));
  expect(rows.at(-1)?.depth).toBe(11999);
  items[0].parentId = "11999";
  expect(libraryRows(items, new Set(), new Set(["11999"]))).toEqual([]);
});
