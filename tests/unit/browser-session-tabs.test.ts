import { expect, it } from "vitest";
import {
  addBrowserTab,
  modifyBrowserTabs,
  parseBrowserWorkspace,
  resetSessionBrowserTabs,
  selectBrowserTab,
  setBrowserRowCount,
  updateBrowserTab,
} from "../../src/lib/local-files/browser-tabs";
import { navigateBrowserPane } from "../../src/lib/local-files/browser-state";

it("restarts each row with one blank tab and keeps layout choices", () => {
  let state = updateBrowserTab(parseBrowserWorkspace(null), 0, (tab) => ({
    ...navigateBrowserPane(tab, "expired", "base"),
    showHidden: true,
    view: "tree",
  }));
  state = addBrowserTab(addBrowserTab(state, 0), 0);
  state = selectBrowserTab(state, 0, 2, true);
  const kept = state.groups[0].tabs[1].tabId;
  state = updateBrowserTab(state, 0, (tab) => ({ ...tab, view: "tree" }));
  state = modifyBrowserTabs(state, 0, kept, "pin");
  state = { ...setBrowserRowCount(state, 0, 2), ratio: 0.6 };

  const next = resetSessionBrowserTabs(state);
  expect(next.groups[0]).toEqual({
    tabs: [
      {
        tabId: kept,
        sort: "name",
        showHidden: true,
        view: "tree",
        history: [],
        index: -1,
      },
    ],
    closed: [],
    active: 0,
  });
  expect(next.extraGroups![0][0].tabs[0].history).toEqual([]);
  expect(next.visibleRows).toEqual([2, 1]);
  expect(next.ratio).toBe(0.6);
  expect(
    resetSessionBrowserTabs(parseBrowserWorkspace(null)).extraGroups,
  ).toBeUndefined();
});
