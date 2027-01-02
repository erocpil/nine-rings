import { beforeEach, expect, it } from "vitest";
import { isRawPreedit } from "../../src/extensions/DeferredHeadingInput";
import {
  HEADING_TRACE_WINDOW_MS,
  clearHeadingTrace,
  headingTraceCount,
  headingTraceReport,
  quoteTraceText,
  startHeadingTrace,
} from "../../src/lib/heading-input-trace";

beforeEach(clearHeadingTrace);

it("reports nothing until a heading shortcut is traced", () => {
  expect(headingTraceCount()).toBe(0);
  expect(headingTraceReport("UA")).toBe("");
});

it("keeps the latest bounded sessions and expires old ones", () => {
  const first = startHeadingTrace("first", 0);
  const sessions = [1, 2, 3].map((at) => startHeadingTrace(`s${at}`, 1000));
  expect(first.active(1)).toBe(false);
  expect(headingTraceCount()).toBe(3);
  const last = sessions[2];
  expect(last.active(1000 + HEADING_TRACE_WINDOW_MS)).toBe(true);
  expect(last.active(1001 + HEADING_TRACE_WINDOW_MS)).toBe(false);
  for (let at = 0; at < 402; at++) last.record(`e${at}`, 1012);
  const report = headingTraceReport("UA");
  expect(report.startsWith("heading-input-trace v1 UA")).toBe(true);
  expect(report).not.toContain("first");
  expect(report).toContain("+12ms e0");
  expect(report).toContain("[2 more events dropped]");
  clearHeadingTrace();
  expect(last.active(1000)).toBe(false);
});

it("quotes and truncates traced text", () => {
  expect(quoteTraceText(null)).toBe("-");
  expect(quoteTraceText("abcdef", 3)).toBe('"abc…"');
  expect(quoteTraceText("## ")).toBe('"## "');
});

it("recognizes only Latin preedit left unchanged", () => {
  expect(isRawPreedit("rsqn", "rsqn")).toBe(true);
  expect(isRawPreedit("da bao", "da bao")).toBe(true);
  expect(isRawPreedit("打包", "rsqn")).toBe(false);
  expect(isRawPreedit("打包", "打包")).toBe(false);
  expect(isRawPreedit("rsqn打包", "rsqn")).toBe(false);
  expect(isRawPreedit("", "")).toBe(false);
});
