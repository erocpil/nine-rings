import { describe, expect, it } from "vitest";
import {
  captureOptionsHeightChanged,
  captureOptionsInFlow,
  captureOptionsMeasuring,
  captureOptionsMounted,
  captureToolbarBusy,
  captureToolbarShowsOptions,
} from "../../src/apps/cross/capture/options-layout";

describe("截屏选项开关顺序", () => {
  it("测量阶段挂上选项但不进入可见工具栏布局", () => {
    expect(captureOptionsMounted("measuring")).toBe(true);
    expect(captureOptionsMeasuring("measuring")).toBe(true);
    expect(captureOptionsInFlow("measuring")).toBe(false);
    expect(captureToolbarShowsOptions("measuring")).toBe(true);
    expect(captureToolbarBusy("measuring")).toBe(true);
  });

  it("展开后选项进入布局，收起过程中保持挂载直到窗口缩回", () => {
    expect(captureOptionsInFlow("options")).toBe(true);
    expect(captureOptionsMeasuring("options")).toBe(false);
    expect(captureOptionsMounted("closing")).toBe(true);
    expect(captureOptionsInFlow("closing")).toBe(true);
    expect(captureToolbarBusy("closing")).toBe(true);
    expect(captureOptionsMounted("bar")).toBe(false);
    expect(captureToolbarShowsOptions("bar")).toBe(false);
    expect(captureToolbarBusy("bar")).toBe(false);
  });

  it("打开后只在内容高度真变时再次改窗口", () => {
    expect(captureOptionsHeightChanged(0, 281)).toBe(false);
    expect(captureOptionsHeightChanged(281, 281)).toBe(false);
    expect(captureOptionsHeightChanged(281, 304)).toBe(true);
  });
});
