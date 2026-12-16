import { expect, it, vi } from "vitest";
import {
  batchSteps,
  prepareCloseSteps,
  validateDiscardPlans,
  type CloseBatchRow,
  type CloseBatchDecision,
  type PrepareClose,
} from "../../src/apps/cross/close-batch";

const rows: CloseBatchRow[] = [
  { id: "a", name: "a", status: "save" },
  { id: "b", name: "b", status: "untitled" },
  { id: "c", name: "c", status: "conflict" },
];
it("limits a save pass to currently eligible files without revisiting completed rows", () => {
  const done = new Map<string, CloseBatchDecision>();
  expect(
    batchSteps(rows, done, {}, {}, "save").map((item) => item.row.id),
  ).toEqual(["a"]);
  done.set("a", { decision: "keep" });
  expect(
    batchSteps(rows, done, { c: "save" }, {}, "save").map(
      (item) => item.row.id,
    ),
  ).toEqual(["c"]);
  expect(
    batchSteps(rows, done, {}, { b: "discard" }, "draft").map(
      (item) => item.action,
    ),
  ).toEqual(["draft", "draft"]);
});
it("retries only unfinished work and never executes a discard during preparation", async () => {
  const done = new Map<string, CloseBatchDecision>();
  const discard = vi.fn(async () => {});
  let valid = true,
    retry = false;
  const prepare: PrepareClose = vi.fn(async (id, choice) => {
    if (id === "c" && !retry) throw new Error("disk");
    if (choice === "discard") return { decision: discard, valid: () => valid };
    return { prepared: () => true };
  });
  const progress = vi.fn(),
    report = vi.fn();
  const run = () =>
    prepareCloseSteps(
      batchSteps(rows, done, {}, { a: "save", b: "discard" }, "custom"),
      done,
      prepare,
      progress,
      report,
    );
  expect(await run()).toBe(false);
  expect([...done.keys()]).toEqual(["a"]);
  expect(report).toHaveBeenCalledWith("c", {
    label: "草稿未保留",
    error: "disk",
  });
  retry = true;
  expect(await run()).toBe(true);
  expect([...done.keys()]).toEqual(["a", "c", "b"]);
  expect(prepare).toHaveBeenCalledTimes(5);
  expect(progress).toHaveBeenLastCalledWith(1, rows[2], "draft");
  validateDiscardPlans(done);
  valid = false;
  expect(() => validateDiscardPlans(done)).toThrow("未开始放弃");
  expect(discard).not.toHaveBeenCalled();
});
it("rejects path components, empty names, normalization aliases and excessive encoded byte length", async () => {
  const { proposedNameErrors } =
    await import("../../src/apps/cross/useBatchDestination");
  const values = [
    "",
    "../escape",
    "a/b",
    "a\\b",
    "x:y",
    "..",
    "\tbad",
    "字".repeat(86),
    "Å.TXT",
    "a\u030a.txt",
    "ok",
  ];
  const result = proposedNameErrors(
    values.map((name, index) => ({ name, id: String(index) })),
  );
  expect(result.slice(0, -1).every(Boolean)).toBe(true);
  expect(result[8]).toContain("重复");
  expect(result[9]).toContain("重复");
  expect(result[10]).toBeNull();
});
