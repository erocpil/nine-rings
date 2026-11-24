import { expect, it } from "vitest";
import type { FileNode } from "../../src/lib/local-files/file-model";
import {
  revokeBrowserRoot,
  selectBrowserTab,
  modifyBrowserTabs,
  activateBrowserRow,
  activeBrowserPanes,
  addBrowserTab,
  revealBrowserFile,
  browserSideRows,
  exchangeBrowserPanes,
  mirrorBrowserPath,
  parseBrowserWorkspace,
  reconcileBrowserTabs,
  setBrowserRowCount,
  updateBrowserRow,
} from "../../src/lib/local-files/browser-tabs";
import {
  browserLocation,
  navigateBrowserPane,
} from "../../src/lib/local-files/browser-state";
import {
  displayToolCommand,
  workbenchDropInvocation,
  parseWorkbenchTools,
  serializeWorkbenchTools,
  validateWorkbenchTool,
  type WorkbenchTool,
} from "../../src/apps/file-workbench/custom-tools";
import { nextWorkbenchPreview } from "../../src/apps/file-workbench/preview-navigation";

it("stacked rows keep distinct tabs, active source/target and parked rows across serialization", () => {
  let state = parseBrowserWorkspace(null);
  state = updateBrowserRow(state, 0, 0, (pane) =>
    navigateBrowserPane(pane, "root", "one"),
  );
  state = setBrowserRowCount(state, 0, 3);
  state = updateBrowserRow(state, 0, 1, (pane) =>
    navigateBrowserPane(pane, "root", "two"),
  );
  expect(browserLocation(activeBrowserPanes(state)[0])?.node).toBe("one");
  state = activateBrowserRow(state, 0, 1);
  state = addBrowserTab(state, 0);
  expect(browserSideRows(state, 0).map((group) => group.tabs.length)).toEqual([
    1, 2, 1,
  ]);
  state = setBrowserRowCount(state, 0, 1);
  expect(browserLocation(activeBrowserPanes(state)[0])?.node).toBe("one");
  state = setBrowserRowCount(
    parseBrowserWorkspace(JSON.stringify(state)),
    0,
    3,
  );
  expect(browserLocation(browserSideRows(state, 0)[1].tabs[1])?.node).toBe(
    "two",
  );
  expect(browserSideRows(state, 0)[1].tabs.length).toBe(2);
  expect(
    new Set(
      browserSideRows(state, 0).flatMap((group) =>
        group.tabs.map((tab) => tab.tabId),
      ),
    ).size,
  ).toBe(4);
  expect(setBrowserRowCount(state, 0, 5)).toBe(state);
  expect(
    updateBrowserRow(state, 0, 9, (pane) =>
      navigateBrowserPane(pane, "wrong", "path"),
    ),
  ).toBe(state);
  const corrupt = JSON.parse(JSON.stringify(state));
  corrupt.extraGroups[0][0].tabs[0].tabId = corrupt.groups[0].tabs[0].tabId;
  const repaired = browserSideRows(
    parseBrowserWorkspace(JSON.stringify(corrupt)),
    0,
  ).flatMap((group) => group.tabs.map((tab) => tab.tabId));
  expect(new Set(repaired).size).toBe(repaired.length);
});
it("directory mutations reconcile every row, while exchange and mirror retain active-row semantics", () => {
  let state = setBrowserRowCount(parseBrowserWorkspace(null), 0, 2);
  state = updateBrowserRow(state, 0, 1, (pane) =>
    navigateBrowserPane(pane, "root", "old/sub"),
  );
  state = reconcileBrowserTabs(state, {
    kind: "move",
    rootId: "root",
    node: "old",
    targetRootId: "root",
    targetNode: "new",
  });
  state = activateBrowserRow(state, 0, 1);
  expect(browserLocation(activeBrowserPanes(state)[0])?.node).toBe("new/sub");
  state = mirrorBrowserPath(state);
  expect(browserLocation(activeBrowserPanes(state)[1])?.node).toBe("new/sub");
  state = exchangeBrowserPanes(state);
  expect(state.activeRows?.[1]).toBe(1);
  expect(state.visibleRows?.[1]).toBe(2);
  expect(browserLocation(activeBrowserPanes(state)[1])?.node).toBe("new/sub");
  expect(parseBrowserWorkspace(JSON.stringify(state)).activeRows?.[1]).toBe(1);
});
it("tool definitions validate names, command/argument limits and safe imported image formats", () => {
  const tool: WorkbenchTool = {
    id: "one",
    name: "Editor",
    command: "/Applications/My Editor.app",
    arguments: "{files}\n--test",
    hint: "Open selected files",
    icon: { kind: "unicode", value: "🛠" },
  };
  expect(() => validateWorkbenchTool(tool)).not.toThrow();
  expect(
    parseWorkbenchTools(
      JSON.stringify([
        tool,
        tool,
        null,
        {
          ...tool,
          id: "bad",
          icon: { kind: "image", value: "https://example.com/icon.svg" },
        },
      ]),
    ),
  ).toEqual([tool]);
  for (const changes of [
    { name: "" },
    { command: "a\nb" },
    { arguments: "\0" },
    { arguments: "x\n".repeat(65) },
    { icon: { kind: "unicode", value: "x".repeat(17) } },
  ])
    expect(() =>
      validateWorkbenchTool({ ...tool, ...changes } as WorkbenchTool),
    ).toThrow();
  expect(parseWorkbenchTools("bad json")).toEqual([]);
  expect(serializeWorkbenchTools([tool])).toBe(JSON.stringify([tool]));
  expect(() =>
    serializeWorkbenchTools(Array.from({ length: 33 }, () => tool)),
  ).toThrow("32");
  const large = {
    ...tool,
    icon: {
      kind: "image" as const,
      value: "data:image/png;base64," + "a".repeat(170000),
    },
  };
  expect(() =>
    serializeWorkbenchTools(
      Array.from({ length: 32 }, (_, id) => ({ ...large, id: String(id) })),
    ),
  ).toThrow("配置过大");
});
it("full-view navigation follows sorted text/image/PDF siblings, skips directories, links and binaries, and never wraps", () => {
  const nodes = [
    "a.c",
    "folder",
    "alias.pdf",
    "missing.png",
    "b.pdf",
    "c.png",
    "d.md",
    "large.txt",
  ].map((name): FileNode => ({
    id: name,
    name,
    directory: name === "folder",
    size: name === "large.txt" ? 5 * 1024 * 1024 : 20,
    link:
      name === "alias.pdf"
        ? "file"
        : name === "missing.png"
          ? "missing"
          : undefined,
  }));
  expect(nextWorkbenchPreview(nodes, "a.c", 1)?.id).toBe("b.pdf");
  expect(nextWorkbenchPreview(nodes, "b.pdf", -1)?.id).toBe("a.c");
  expect(nextWorkbenchPreview(nodes, "c.png", 1)?.id).toBe("d.md");
  expect(nextWorkbenchPreview(nodes, "c.png", -1)?.id).toBe("b.pdf");
  expect(nextWorkbenchPreview(nodes, "d.md", 1)).toBeUndefined();
  expect(nextWorkbenchPreview(nodes, "a.c", -1)).toBeUndefined();
  expect(nextWorkbenchPreview(nodes, "missing", 1)).toBeUndefined();
});

it("tool separators and capture modes round-trip without changing legacy launchers or argument boundaries", () => {
  const separator: WorkbenchTool = {
    id: "separator",
    kind: "separator",
    name: "分隔符",
    command: "",
    arguments: "",
    hint: "",
    icon: { kind: "preset", value: "plus" },
  };
  const capture: WorkbenchTool = {
    ...separator,
    id: "capture",
    kind: "command",
    execution: "capture",
    name: "test",
    command: "tool",
    arguments: "{files}",
  };
  expect(
    parseWorkbenchTools(serializeWorkbenchTools([separator, capture])),
  ).toEqual([separator, capture]);
  expect(() =>
    validateWorkbenchTool({
      ...capture,
      execution: "invalid",
    } as unknown as WorkbenchTool),
  ).toThrow();
  expect(
    displayToolCommand({
      program: "/my tool",
      arguments: ["a b", "$(echo x)", 'a"b'],
      directory: "/root",
    }),
  ).toBe('"/my tool" "a b" "$(echo x)" "a\\"b"');
});

it("grant revocation cleans stacked and closed histories by identity without blocking a parent's child path", () => {
  let state = parseBrowserWorkspace(null);
  state = updateBrowserRow(state, 0, 0, (pane) =>
    navigateBrowserPane(
      navigateBrowserPane(pane, "parent", "child"),
      "child-grant",
      "",
    ),
  );
  state = addBrowserTab(state, 0);
  state = updateBrowserRow(state, 0, 0, (pane) =>
    navigateBrowserPane(pane, "child-grant", "deep"),
  );
  state = {
    ...state,
    groups: [
      {
        ...state.groups[0],
        closed: state.groups[0].tabs.map((tab) => ({
          ...tab,
          tabId: `closed-${tab.tabId}`,
        })),
      },
      state.groups[1],
    ],
  };
  state = setBrowserRowCount(state, 0, 2);
  state = updateBrowserRow(state, 0, 1, (pane) =>
    navigateBrowserPane(pane, "child-grant", "more"),
  );
  const result = revokeBrowserRoot(state, "child-grant", "parent");
  for (const group of browserSideRows(result, 0))
    for (const tab of [...group.tabs, ...(group.closed ?? [])])
      expect(tab.history.every((entry) => entry.rootId !== "child-grant")).toBe(
        true,
      );
  expect(result.groups[0].tabs[0].history).toContainEqual(
    expect.objectContaining({ rootId: "parent", node: "child" }),
  );
  expect(result.groups[0].closed).toHaveLength(1);
  expect(result.groups[0].closed?.[0].history).toEqual([
    expect.objectContaining({ rootId: "parent", node: "child" }),
  ]);
  const final = revokeBrowserRoot(result, "parent");
  expect(
    browserSideRows(final, 0).every((group) =>
      group.tabs.every((tab) => !tab.history.length && tab.index === -1),
    ),
  ).toBe(true);
});
it("confirmed pinned closure handles the final tab and bulk closures without weakening default protection", () => {
  let state = updateBrowserTabForTest();
  function updateBrowserTabForTest() {
    return updateBrowserRow(parseBrowserWorkspace(null), 0, 0, (pane) =>
      navigateBrowserPane(pane, "r", "dir"),
    );
  }
  const id = state.groups[0].tabs[0].tabId;
  state = modifyBrowserTabs(state, 0, id, "pin");
  expect(selectBrowserTab(state, 0, 0, true)).toBe(state);
  const closed = selectBrowserTab(state, 0, 0, true, true);
  expect(closed.groups[0].tabs).toHaveLength(1);
  expect(browserLocation(closed.groups[0].tabs[0])).toBeUndefined();
  expect(closed.groups[0].closed?.[0].tabId).toBe(id);
  state = addBrowserTab(state, 0);
  const other = state.groups[0].tabs[1].tabId;
  expect(
    modifyBrowserTabs(state, 0, other, "others").groups[0].tabs,
  ).toHaveLength(2);
  expect(
    modifyBrowserTabs(state, 0, other, "others", true).groups[0].tabs.map(
      (tab) => tab.tabId,
    ),
  ).toEqual([other]);
});
it("continuous previews retain large images without applying the text budget", () => {
  const nodes = [
    { id: "a.c", name: "a.c", directory: false, size: 20 },
    {
      id: "large.png",
      name: "large.png",
      directory: false,
      size: 200 * 1024 * 1024,
    },
  ];
  expect(nextWorkbenchPreview(nodes, "a.c", 1)?.id).toBe("large.png");
});

it("dropping on a tool freezes source files rather than using the active target pane", () => {
  const tool: WorkbenchTool = {
    id: "open",
    name: "Editor",
    command: "editor",
    arguments: "--new-window",
    hint: "",
    icon: { kind: "preset", value: "code" },
  };
  const source = {
    rootId: "source",
    rootName: "Source",
    parent: "docs",
    nodes: ["docs/a.md", "docs/b.md"],
  };
  const result = workbenchDropInvocation(
    tool,
    {
      rootId: "other",
      node: "unrelated",
      selected: ["unrelated/c.md"],
      targetRootId: "target",
      targetNode: "out",
    },
    source,
  );
  expect(result.tool.arguments).toBe("--new-window\n{files}");
  expect(result.context).toEqual({
    rootId: "source",
    node: "docs",
    selected: ["docs/a.md", "docs/b.md"],
    targetRootId: "target",
    targetNode: "out",
  });
  source.nodes.length = 0;
  expect(result.context.selected).toHaveLength(2);
  expect(tool.arguments).toBe("--new-window");
  expect(
    workbenchDropInvocation({ ...tool, arguments: "--input={file}" }, null, {
      ...source,
      nodes: ["docs/a.md"],
    }).tool.arguments,
  ).toBe("--input={file}");
  expect(() =>
    workbenchDropInvocation({ ...tool, kind: "separator" }, null, source),
  ).toThrow("不能接收文件");
});

it("includes EPUB archives in full-view sibling navigation without treating ZIPs as books", () => {
  const nodes = ["a.pdf", "b.epub", "c.zip", "d.c"].map((name) => ({
    id: name,
    name,
    directory: false,
    size: 20,
  }));
  expect(nextWorkbenchPreview(nodes, "a.pdf", 1)?.id).toBe("b.epub");
  expect(nextWorkbenchPreview(nodes, "b.epub", 1)?.id).toBe("d.c");
});

it("reveal reuses a matching pinned directory without duplicating tabs, while explicit + still duplicates", () => {
  let state = parseBrowserWorkspace(null);
  state = updateBrowserRow(state, 0, 0, (pane) =>
    navigateBrowserPane(pane, "root", "Downloads"),
  );
  state = modifyBrowserTabs(state, 0, state.groups[0].tabs[0].tabId, "pin");
  const original = state.groups[0].tabs[0].tabId;
  for (let i = 0; i < 10; i++)
    state = parseBrowserWorkspace(
      JSON.stringify(revealBrowserFile(state, "root", "Downloads/file.md")),
    );
  expect(state.groups[0].tabs).toHaveLength(1);
  expect(state.groups[0].tabs[0].tabId).toBe(original);
  expect(state.groups[0].tabs[0].pinned).toBe(true);
  state = revealBrowserFile(state, "root", "Documents/file.md");
  expect(state.groups[0].tabs).toHaveLength(2);
  state = revealBrowserFile(state, "root", "Downloads/other.md");
  expect(state.groups[0].tabs).toHaveLength(2);
  expect(state.groups[0].active).toBe(0);
  state = addBrowserTab(state, 0);
  expect(state.groups[0].tabs).toHaveLength(3);
});

it("directory tab diagnostics are bounded, contain no paths and cannot break browsing on storage failure", async () => {
  const { recordBrowserTabEvent, BROWSER_TAB_DIAGNOSTICS_KEY } =
    await import("../../src/lib/local-files/browser-tab-diagnostics");
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const state = updateBrowserRow(parseBrowserWorkspace(null), 0, 0, (pane) =>
    navigateBrowserPane(pane, "private-root", "private-path"),
  );
  for (let i = 0; i < 60; i++) recordBrowserTabEvent(store, "restore", state);
  const raw = values.get(BROWSER_TAB_DIAGNOSTICS_KEY)!;
  expect(JSON.parse(raw)).toHaveLength(40);
  expect(raw).not.toContain("private-root");
  expect(raw).not.toContain("private-path");
  expect(() =>
    recordBrowserTabEvent(
      {
        getItem: () => {
          throw new Error("quota");
        },
        setItem: () => {},
      },
      "restore",
      state,
    ),
  ).not.toThrow();
});

it("reveals an existing directory on the other side or another visible row", () => {
  let state = parseBrowserWorkspace(null);
  state = setBrowserRowCount(state, 0, 2);
  state = updateBrowserRow(state, 0, 1, (pane) =>
    navigateBrowserPane(pane, "root", "Documents"),
  );
  state = activateBrowserRow(state, 1, 0);
  const id = browserSideRows(state, 0)[1].tabs[0].tabId;
  const result = revealBrowserFile(state, "root", "Documents/guide.md");
  expect(result.active).toBe(0);
  expect(result.activeRows?.[0]).toBe(1);
  expect(result.groups[0].tabs[0].tabId).toBe(id);
  expect(result.groups[1].tabs).toHaveLength(1);
  expect(browserLocation(activeBrowserPanes(result)[0])?.selected).toEqual([
    "Documents/guide.md",
  ]);
});

it("only repairs the unchanged legacy duplicate supported by local diagnostics", async () => {
  const { repairLegacyRevealDuplicate } =
    await import("../../src/lib/local-files/browser-tab-diagnostics");
  const location = (node: string, selected: string[] = []) => ({
    rootId: "root",
    node,
    selected,
    scrollTop: 0,
  });
  const saved = parseBrowserWorkspace(
    JSON.stringify({
      version: 2,
      active: 1,
      groups: [
        {
          active: 0,
          tabs: [
            {
              tabId: "left",
              pinned: true,
              index: 0,
              history: [location("Documents")],
            },
          ],
        },
        {
          active: 1,
          tabs: [
            {
              tabId: "right",
              pinned: true,
              index: 0,
              history: [location("Downloads")],
            },
            {
              tabId: "legacy",
              index: 1,
              showHidden: true,
              history: [
                location("Downloads"),
                location("Documents", ["Documents/guide.md"]),
              ],
            },
          ],
        },
      ],
    }),
  );
  const restore = { cause: "restore", counts: [1, 1] };
  const store = (cause: string) => ({
    setItem() {},
    getItem: () =>
      JSON.stringify([
        restore,
        { cause, counts: [1, 2], active: 1 },
        { cause: "restore", counts: [1, 2] },
      ]),
  });
  const repaired = repairLegacyRevealDuplicate(store("reveal-file"), saved);
  expect(repaired.groups[1].tabs.map((tab) => tab.tabId)).toEqual(["right"]);
  expect(repaired.groups[1].active).toBe(0);
  expect(repairLegacyRevealDuplicate(store("new-tab-button"), saved)).toBe(
    saved,
  );
  expect(repairLegacyRevealDuplicate(store("reveal-file"), repaired)).toBe(
    repaired,
  );
  const edited = updateBrowserRow(saved, 1, 0, (pane) =>
    navigateBrowserPane(pane, "root", "Elsewhere"),
  );
  expect(repairLegacyRevealDuplicate(store("reveal-file"), edited)).toBe(
    edited,
  );
});
