import { describe, expect, it, vi } from "vitest";
import {
  extendLocalFilePage,
  type ListedFilePage,
} from "../../src/lib/local-files/tree";

function page(ids: string[], next: number | null, listingKey = "current") {
  return {
    nodes: ids.map((id) => ({ id, name: id, directory: false, size: 0 })),
    next,
    listingKey,
  } satisfies ListedFilePage;
}

describe("local file tree pagination", () => {
  it("merges overlapping pages until the expected file is found", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(page(["a", "b"], 3))
      .mockResolvedValueOnce(page(["target"], 4));
    const result = await extendLocalFilePage(
      page(["a"], 1),
      read,
      (current) => !current.nodes.some((node) => node.id === "target"),
    );
    expect(result).toEqual(page(["a", "b", "target"], 4));
    expect(read.mock.calls).toEqual([[1], [3]]);
  });

  it("rejects a cursor that would repeatedly fetch the same page", async () => {
    const read = vi.fn().mockResolvedValue(page(["a"], 1));
    await expect(
      extendLocalFilePage(page(["a"], 1), read, () => true),
    ).rejects.toThrow("目录分页位置无效");
    expect(read).toHaveBeenCalledOnce();
  });

  it("rejects mixing pages from different listings", async () => {
    await expect(
      extendLocalFilePage(
        page(["a"], 1),
        async () => page(["b"], null, "new-filter"),
        () => true,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
