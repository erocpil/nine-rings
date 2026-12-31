import { expect, it } from "vitest";
import {
  WORKBENCH_TAB_CLOSING,
  workbenchNativeCloseBlock,
} from "../../src/apps/cross/operations";

it("reports why a native close is cancelled instead of failing silently", () => {
  expect(workbenchNativeCloseBlock(true, () => {})).toBe(WORKBENCH_TAB_CLOSING);
  expect(
    workbenchNativeCloseBlock(false, () => {
      throw new Error(
        "目录操作尚未结束，请在操作队列中等待完成或停止，再打开文件或退出。",
      );
    }),
  ).toBe(
    "Error: 目录操作尚未结束，请在操作队列中等待完成或停止，再打开文件或退出。",
  );
  expect(workbenchNativeCloseBlock(false, () => {})).toBeUndefined();
});
