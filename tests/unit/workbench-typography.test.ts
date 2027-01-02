import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_TYPOGRAPHY,
  TYPOGRAPHY_KEY,
  parseWorkbenchTypography,
  saveWorkbenchTypography,
  workbenchTypographyVariables,
} from "../../src/apps/cross/typography";
afterEach(() => vi.unstubAllGlobals());
it("uses independent 18px defaults and sanitizes persisted values", () => {
  expect(parseWorkbenchTypography(null)).toEqual(DEFAULT_TYPOGRAPHY);
  expect(parseWorkbenchTypography("broken")).toEqual(DEFAULT_TYPOGRAPHY);
  expect(parseWorkbenchTypography("null")).toEqual(DEFAULT_TYPOGRAPHY);
  expect(
    parseWorkbenchTypography(
      JSON.stringify({
        note_font_size: 100,
        source_font_family: "unknown",
        editor_font_family: "serif",
        editor_line_height: 0,
        editor_block_spacing: -1,
      }),
    ),
  ).toEqual({
    ...DEFAULT_TYPOGRAPHY,
    note_font_size: 32,
    editor_font_family: "serif",
    editor_line_height: 1.2,
    editor_block_spacing: 0,
  });
});
it("reuses appearance variables for classic and non-Classic reading gaps", () => {
  const vars = workbenchTypographyVariables({
    ...DEFAULT_TYPOGRAPHY,
    note_font_size: 20,
    editor_block_spacing: 1.5,
  });
  expect(vars["--editor-font-size"]).toBe("20px");
  expect(vars["--editor-block-spacing"]).toBe("1.5em");
  expect(vars["--style-block-gap"]).toBe("30px");
});
it("notifies other sessions only after persistence succeeds", () => {
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  const setItem = vi.fn();
  saveWorkbenchTypography(
    { getItem: () => null, setItem },
    { ...DEFAULT_TYPOGRAPHY, note_font_size: 22 },
  );
  expect(setItem).toHaveBeenCalledWith(
    TYPOGRAPHY_KEY,
    expect.stringContaining('"note_font_size":22'),
  );
  expect(dispatchEvent).toHaveBeenCalledTimes(1);
  dispatchEvent.mockClear();
  expect(() =>
    saveWorkbenchTypography(
      {
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
      },
      DEFAULT_TYPOGRAPHY,
    ),
  ).toThrow("quota");
  expect(dispatchEvent).not.toHaveBeenCalled();
});
it("restores the saved typography when the block display write fails", () => {
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { dispatchEvent });
  const original = JSON.stringify({ note_font_size: 20 });
  let saved = original;
  const store = {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
  };
  const storage = {
    getItem: () => null,
    setItem: vi.fn(() => {
      throw new Error("quota");
    }),
  };
  vi.stubGlobal("localStorage", storage);
  expect(() =>
    saveWorkbenchTypography(
      store,
      { ...DEFAULT_TYPOGRAPHY, note_font_size: 22 },
      { preferences: { wrap: false }, height: 60 },
    ),
  ).toThrow("quota");
  expect(saved).toBe(original);
  expect(dispatchEvent).not.toHaveBeenCalled();
});
it("keeps the source font size independent of the body size", () => {
  const parse = (value: object) =>
    parseWorkbenchTypography(JSON.stringify(value));
  expect(parse({ note_font_size: 22 }).source_font_size).toBe(14);
  expect(parse({ source_font_size: 16 })).toMatchObject({
    source_font_size: 16,
    note_font_size: 18,
  });
  expect(parse({ source_font_size: 2 }).source_font_size).toBe(10);
  expect(parse({ source_font_size: 99 }).source_font_size).toBe(32);
  expect(parse({ source_font_size: "20" }).source_font_size).toBe(14);
});
