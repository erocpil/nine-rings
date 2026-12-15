import { expect, it, vi } from "vitest";
import {
  expandBrowserTree,
  TREE_LIMITS,
} from "../../src/lib/local-files/browser-tree-expansion";
import type { FilePage } from "../../src/lib/local-files/file-model";

const dir = (id: string) => ({ id, name: id, directory: true, size: 0 });
const page = (...paths: string[]): FilePage => ({
  nodes: paths.map(dir),
  next: null,
});
const base = () => ({
  parent: "base",
  limits: TREE_LIMITS.local,
  signal: new AbortController().signal,
  items: [dir("base/a")],
  cached: () => undefined,
});

it("follows real children in breadth first order across pages and skips links and failed siblings", async () => {
  const calls: string[] = [];
  const result = await expandBrowserTree({
    ...base(),
    items: [
      dir("base/a"),
      dir("base/b"),
      dir("base/a"),
      { ...dir("base/link"), link: "directory" },
      dir("outside"),
    ],
    cached: (path) =>
      path === "base/a" ? { ...page("base/a/deep"), next: 5 } : undefined,
    async read(path, offset) {
      calls.push(path + "@" + offset);
      if (path === "base/b") throw Error("denied");
      return path === "base/a" ? page("base/a/last") : page();
    },
  });
  expect(calls).toEqual([
    "base/a@5",
    "base/b@0",
    "base/a/deep@0",
    "base/a/last@0",
  ]);
  expect(result.updates.get("base/a")).toEqual(
    page("base/a/deep", "base/a/last"),
  );
  expect(result).toMatchObject({
    failed: 1,
    limited: false,
    pages: 4,
    nodes: 1,
  });
});

it.each(["local", "remote"] as const)(
  "bounds wide folders and serializes %s reads",
  async (kind) => {
    const limits = TREE_LIMITS[kind];
    let active = 0,
      peak = 0;
    const result = await expandBrowserTree({
      ...base(),
      limits,
      items: Array.from({ length: 10000 }, (_, index) => dir("base/" + index)),
      async read() {
        peak = Math.max(peak, ++active);
        if (kind === "remote")
          await new Promise((resolve) => setTimeout(resolve, 10));
        active--;
        return page();
      },
    });
    expect(peak).toBe(1);
    expect(result.limited).toBe(true);
    expect(result.updates.size).toBe(limits.pages);
  },
);

it("does not publish a truncated page or keep reading after cancellation", async () => {
  const result = await expandBrowserTree({
    ...base(),
    limits: { pages: 4, nodes: 1 },
    read: async () => page("base/a/first", "base/a/next"),
  });
  expect(result.limited).toBe(true);
  expect(result.updates.size).toBe(0);
  const controller = new AbortController();
  const read = vi.fn(async () => {
    controller.abort();
    return page("base/a/late");
  });
  await expect(
    expandBrowserTree({ ...base(), signal: controller.signal, read }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledTimes(1);
});
