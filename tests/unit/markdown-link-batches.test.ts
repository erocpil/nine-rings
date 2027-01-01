import { expect, it } from "vitest";
import {
  MARKDOWN_LINK_BATCHES_KEY,
  appendMarkdownLinkMove,
  clearMarkdownLinkBatch,
  latestMarkdownLinkBatch,
  readMarkdownLinkBatch,
  readMarkdownLinkBatches,
  saveMarkdownLinkBatch,
} from "../../src/apps/cross/markdown-link-batches";
import type { BrowserSettingsStore } from "../../src/lib/local-files/browser-workspace-contract";

function memoryStore(
  seed: Record<string, string> = {},
): BrowserSettingsStore & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

it("persists unfinished batches per root and restores the latest for the toolbar", () => {
  const store = memoryStore();
  saveMarkdownLinkBatch(store, {
    rootId: "root-a",
    moves: [{ from: "old.md", to: "new.md" }],
    updated: new Set(["done.md"]),
  });
  saveMarkdownLinkBatch(store, {
    rootId: "root-b",
    moves: [{ from: "a", to: "b" }],
    updated: new Set(),
  });
  expect(readMarkdownLinkBatches(store)["root-a"].updated.has("done.md")).toBe(
    true,
  );
  expect(latestMarkdownLinkBatch(store)?.rootId).toBe("root-b");
  expect(readMarkdownLinkBatch(store, "root-a")?.moves).toEqual([
    { from: "old.md", to: "new.md" },
  ]);
  clearMarkdownLinkBatch(store, "root-b");
  expect(latestMarkdownLinkBatch(store)?.rootId).toBe("root-a");
  expect(JSON.parse(store.data[MARKDOWN_LINK_BATCHES_KEY]).version).toBe(1);
});

it("ignores corrupt payloads and appends same-root moves while clearing updated", () => {
  const store = memoryStore({ [MARKDOWN_LINK_BATCHES_KEY]: "{not-json" });
  expect(readMarkdownLinkBatches(store)).toEqual({});
  const first = appendMarkdownLinkMove(undefined, "root", {
    from: "a",
    to: "b",
  });
  const partial = { ...first, updated: new Set(["guide.md"]) };
  const next = appendMarkdownLinkMove(partial, "root", { from: "c", to: "d" });
  expect(next.moves).toEqual([
    { from: "a", to: "b" },
    { from: "c", to: "d" },
  ]);
  expect(next.updated.size).toBe(0);
  expect(
    appendMarkdownLinkMove(partial, "other", { from: "x", to: "y" }),
  ).toEqual({
    rootId: "other",
    moves: [{ from: "x", to: "y" }],
    updated: new Set(),
  });
});
